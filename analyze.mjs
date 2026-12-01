import fs from "node:fs";
import { DuckDBInstance } from "@duckdb/node-api";

const provider = process.argv[2] ?? "aws";
const container = process.argv[3] ?? "YOUR-CONTAINER"; // Azure only

const config = JSON.parse(fs.readFileSync("providers.json", "utf8"))[provider];
if (!config) {
  console.error(`Unknown provider "${provider}". Use aws or azure.`);
  process.exit(1);
}

const { columns, pricePerGbMonth } = config;
const hotPrice = pricePerGbMonth[config.hotTier];
const coldPrice = pricePerGbMonth[config.coldTier];
const inventoryFile = process.argv[4] ?? `sample-inventory-${provider}.csv`;

const instance = await DuckDBInstance.create(":memory:");
const conn = await instance.connect();

const reader = await conn.runAndReadAll(`
  SELECT
    split_part("${columns.key}", '/', 1) AS folder,
    COUNT(*)::DOUBLE AS files,
    ROUND(SUM("${columns.size}") / 1e9, 2)::DOUBLE AS total_gb,
    ROUND(SUM(CASE
      WHEN CAST("${columns.modified}" AS TIMESTAMPTZ) < now() - INTERVAL 365 DAY
      THEN "${columns.size}" ELSE 0 END) / 1e9, 2)::DOUBLE AS stale_gb
  FROM read_csv_auto('${inventoryFile}')
  GROUP BY folder
  ORDER BY stale_gb DESC
`);

const rows = reader.getRowObjects().map((r) => ({
  ...r,
  monthly_cost: +(r.total_gb * hotPrice).toFixed(2),
  monthly_saving: +(r.stale_gb * (hotPrice - coldPrice)).toFixed(2),
}));

console.log(`\n${config.label}`);
console.table(rows);
const totalSaving = rows.reduce((sum, r) => sum + r.monthly_saving, 0);
console.log(`Estimated saving: $${totalSaving.toFixed(2)} per month`);

// ---- Lifecycle policy builders ----
const stale = rows.filter((r) => r.stale_gb > 0);

function awsPolicy() {
  return {
    Rules: stale.map((r) => ({
      ID: `archive-stale-${r.folder}`,
      Filter: { Prefix: `${r.folder}/` },
      Status: "Enabled",
      Transitions: [{ Days: 365, StorageClass: config.coldTier }],
    })),
  };
}

function azurePolicy() {
  return {
    rules: stale.map((r) => ({
      enabled: true,
      name: `archive-stale-${r.folder}`.replace(/[^a-zA-Z0-9-]/g, "-"),
      type: "Lifecycle",
      definition: {
        actions: {
          baseBlob: { tierToCold: { daysAfterModificationGreaterThan: 365 } },
        },
        filters: {
          blobTypes: ["blockBlob"],
          prefixMatch: [`${container}/${r.folder}/`],
        },
      },
    })),
  };
}

const policy = provider === "azure" ? azurePolicy() : awsPolicy();
const policyFile = `lifecycle-policy-${provider}.json`;
fs.writeFileSync(policyFile, JSON.stringify(policy, null, 2));
console.log(`Wrote ${policyFile}`);