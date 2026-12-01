import fs from "node:fs";
import { DuckDBInstance } from "@duckdb/node-api";

const provider = process.argv[2] ?? "aws";
const container = process.argv[3] ?? "YOUR-CONTAINER"; // Azure only

const config = JSON.parse(fs.readFileSync("providers.json", "utf8"))[provider];
if (!config) {
  console.error(`Unknown provider "${provider}". Use aws or azure.`);
  process.exit(1);
}
const ruleSet = JSON.parse(fs.readFileSync("rules.json", "utf8"));

const { columns, pricePerGbMonth } = config;
const hotPrice = pricePerGbMonth[config.hotTier];
const coldPrice = pricePerGbMonth[config.coldTier];
const inventoryFile = process.argv[4] ?? `sample-inventory-${provider}.csv`;

function ruleFor(folder) {
  const name = folder.toLowerCase();
  return ruleSet.rules.find((r) => r.match.includes(name)) ?? ruleSet.default;
}

// Each folder gets its own "stale after N days" threshold from the rules
const whens = ruleSet.rules
  .flatMap((r) => r.match.map((m) => `WHEN '${m.replace(/'/g, "''")}' THEN ${r.days}`))
  .join(" ");
const thresholdSql = `CASE lower(split_part("${columns.key}", '/', 1)) ${whens} ELSE ${ruleSet.default.days} END`;

const instance = await DuckDBInstance.create(":memory:");
const conn = await instance.connect();

const reader = await conn.runAndReadAll(`
  SELECT
    split_part("${columns.key}", '/', 1) AS folder,
    COUNT(*)::DOUBLE AS files,
    ROUND(SUM("${columns.size}") / 1e9, 2)::DOUBLE AS total_gb,
    ROUND(SUM(CASE
      WHEN CAST("${columns.modified}" AS TIMESTAMPTZ) < now() - to_days(CAST(${thresholdSql} AS INTEGER))
      THEN "${columns.size}" ELSE 0 END) / 1e9, 2)::DOUBLE AS stale_gb
  FROM read_csv_auto('${inventoryFile}')
  GROUP BY folder
  ORDER BY stale_gb DESC
`);

const rows = reader.getRowObjects().map((r) => {
  const rule = ruleFor(r.folder);
  // Deleting saves the full hot price; moving to cold saves the difference
  const savingPerGb = rule.action === "expire" ? hotPrice : hotPrice - coldPrice;
  return {
    ...r,
    action: rule.action,
    after_days: rule.days,
    monthly_cost: +(r.total_gb * hotPrice).toFixed(2),
    monthly_saving: +(r.stale_gb * savingPerGb).toFixed(2),
  };
});

console.log(`\n${config.label}`);
console.table(rows);
const totalSaving = rows.reduce((sum, r) => sum + r.monthly_saving, 0);
console.log(`Estimated saving: $${totalSaving.toFixed(2)} per month`);

// ---- Lifecycle policy builders ----
const stale = rows.filter((r) => r.stale_gb > 0);

function awsPolicy() {
  return {
    Rules: stale.map((r) => {
      const rule = ruleFor(r.folder);
      const base = {
        ID: `${rule.action}-${r.folder}`,
        Filter: { Prefix: `${r.folder}/` },
        Status: "Enabled",
      };
      if (rule.action === "expire") return { ...base, Expiration: { Days: rule.days } };
      return {
        ...base,
        Transitions: [{ Days: rule.days, StorageClass: config.coldTier }],
        ...(rule.expireDays ? { Expiration: { Days: rule.expireDays } } : {}),
      };
    }),
  };
}

function azurePolicy() {
  return {
    rules: stale.map((r) => {
      const rule = ruleFor(r.folder);
      const baseBlob =
        rule.action === "expire"
          ? { delete: { daysAfterModificationGreaterThan: rule.days } }
          : {
              tierToCold: { daysAfterModificationGreaterThan: rule.days },
              ...(rule.expireDays
                ? { delete: { daysAfterModificationGreaterThan: rule.expireDays } }
                : {}),
            };
      return {
        enabled: true,
        name: `${rule.action}-${r.folder}`.replace(/[^a-zA-Z0-9-]/g, "-"),
        type: "Lifecycle",
        definition: {
          actions: { baseBlob },
          filters: { blobTypes: ["blockBlob"], prefixMatch: [`${container}/${r.folder}/`] },
        },
      };
    }),
  };
}

const policy = provider === "azure" ? azurePolicy() : awsPolicy();
const policyFile = `lifecycle-policy-${provider}.json`;
fs.writeFileSync(policyFile, JSON.stringify(policy, null, 2));
console.log(`Wrote ${policyFile}`);