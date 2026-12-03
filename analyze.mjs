import fs from "node:fs";
import path from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";

// Usage: node analyze.mjs aws|azure [container] [inventory.csv | manifest.json]
// Azure manifests are named <rule>-manifest.json
const provider = process.argv[2] ?? "aws";
const container = process.argv[3] ?? "YOUR-CONTAINER"; // Azure only

const config = JSON.parse(fs.readFileSync("providers.json", "utf8"))[provider];
if (!config) {
  console.error(`Unknown provider "${provider}". Use aws or azure.`);
  process.exit(1);
}
const ruleSet = JSON.parse(fs.readFileSync("rules.json", "utf8"));
const { columns, pricePerGbMonth, hotTier, coldTier } = config;
const input = process.argv[4] ?? `sample-inventory-${provider}.csv`;

const GIB = 1024 ** 3; // AWS and Azure bill a "GB" as 2^30 bytes
// S3 does not transition objects under 128 KB by default
const minBytes = provider === "aws" ? 128 * 1024 : 0;
const feePer1000 = config.transitionPer1000; // optional, add it to providers.json

const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;
const id = (s) => `"${String(s).replace(/"/g, '""')}"`;

const instance = await DuckDBInstance.create(":memory:");
const conn = await instance.connect();
const query = async (sql) => (await conn.runAndReadAll(sql)).getRowObjects();

// ---- Load the inventory into one common shape ----
// Azure blob inventory: CSV with a header row. Its manifest lists the CSV files.
async function azureInventory() {
  const manifest = JSON.parse(fs.readFileSync(input, "utf8"));
  if (container === "YOUR-CONTAINER") throw new Error("Give your real container name");
  // Download the CSV files into the same folder as the manifest
  const files = manifest.files.map((f) => lit(path.join(path.dirname(input), path.basename(f.blob))));
  const from = `read_csv([${files}], header=true, all_varchar=true, union_by_name=true)`;
  const header = (await query(`DESCRIBE SELECT * FROM ${from}`)).map((r) => r.column_name);
  for (const n of ["Name", "Content-Length", "Last-Modified", "AccessTier"]) {
    if (!header.includes(n)) throw new Error(`Inventory is missing the ${n} field`);
  }
  const has = (n) => header.includes(n);
  const current = [];
  if (has("Snapshot")) current.push(`COALESCE("Snapshot", '') = ''`);
  if (has("IsCurrentVersion") && has("VersionId"))
    current.push(`(COALESCE("VersionId", '') = '' OR lower("IsCurrentVersion") = 'true')`);
  if (has("Deleted")) current.push(`lower(COALESCE("Deleted", '')) <> 'true'`);
  const keep = [`starts_with("Name", ${lit(`${container}/`)})`];
  if (has("BlobType")) keep.push(`"BlobType" = 'BlockBlob'`); // the policy only covers block blobs
  if (has("hdi_isfolder")) keep.push(`lower(COALESCE("hdi_isfolder", '')) <> 'true'`);
  return {
    from: `${from} WHERE ${keep.join(" AND ")}`,
    key: `substr("Name", ${container.length + 2})`,
    size: `"Content-Length"`,
    modified: `"Last-Modified"`,
    tier: `"AccessTier"`,
    current: current.join(" AND ") || "true",
  };
}

async function source() {
  if (provider === "azure" && input.endsWith(".json")) return azureInventory();
  if (input.endsWith(".json")) {
    // Real S3 Inventory: headerless gzipped CSV, column names live in manifest.json.
    // Download the data files into the same folder as manifest.json.
    const manifest = JSON.parse(fs.readFileSync(input, "utf8"));
    if (manifest.fileFormat !== "CSV") throw new Error("Only CSV inventories are supported");
    const names = manifest.fileSchema.split(",").map((s) => s.trim());
    for (const n of ["Key", "Size", "LastModifiedDate", "StorageClass"]) {
      if (!names.includes(n)) throw new Error(`Inventory is missing the ${n} field`);
    }
    const files = manifest.files.map((f) => lit(path.join(path.dirname(input), path.basename(f.key))));
    return {
      from: `read_csv([${files}], header=false, all_varchar=true, delim=',', quote='"', names=[${names.map(lit)}])`,
      key: `url_decode(replace("Key", '+', '%20'))`,
      size: `"Size"`,
      modified: `"LastModifiedDate"`,
      tier: `"StorageClass"`,
      current: names.includes("IsLatest")
        ? `lower("IsLatest") = 'true' AND lower("IsDeleteMarker") <> 'true'`
        : "true",
    };
  }
  const from = `read_csv(${lit(input)}, header=true, all_varchar=true)`;
  const header = (await query(`DESCRIBE SELECT * FROM ${from}`)).map((r) => r.column_name);
  const tierColumn = columns.tier ?? (provider === "azure" ? "AccessTier" : "storage_class");
  let key = id(columns.key);
  // Azure inventory names can start with the container name: strip it
  if (provider === "azure") {
    const p = lit(`${container}/`);
    key = `CASE WHEN starts_with(${key}, ${p}) THEN substr(${key}, length(${p}) + 1) ELSE ${key} END`;
  }
  return {
    from,
    key,
    size: id(columns.size),
    modified: id(columns.modified),
    tier: header.includes(tierColumn) ? id(tierColumn) : lit(hotTier),
    current: "true",
  };
}

const s = await source();
await conn.run(`
  CREATE TABLE objects AS
  SELECT
    ${s.key} AS key,
    COALESCE(TRY_CAST(${s.size} AS BIGINT), 0) AS size,
    TRY_CAST(${s.modified} AS TIMESTAMPTZ) AS modified,
    COALESCE(NULLIF(${s.tier}, ''), ${lit(hotTier)}) AS tier,
    (${s.current}) AS is_current
  FROM ${s.from}
`);

const [loaded] = await query("SELECT COUNT(*)::DOUBLE AS n FROM objects");
if (loaded.n === 0) throw new Error("No files found. Check the container name and the inventory.");

const [check] = await query(`
  SELECT
    COUNT(*) FILTER (WHERE is_current AND modified IS NULL)::DOUBLE AS bad_dates,
    COALESCE(SUM(size) FILTER (WHERE NOT is_current), 0)::DOUBLE AS old_bytes
  FROM objects
`);
if (check.bad_dates > 0) throw new Error(`${check.bad_dates} objects have an unreadable date`);

// Files at the bucket root have no folder, so no rule should touch them
await conn.run(`
  CREATE TABLE aged AS
  SELECT
    CASE WHEN contains(key, '/') THEN split_part(key, '/', 1) ELSE '' END AS folder,
    tier,
    size >= ${minBytes} AS big_enough,
    date_diff('second', modified, now()) / 86400.0 AS age,
    size
  FROM objects WHERE is_current
`);
const groups = await query("SELECT DISTINCT folder FROM aged ORDER BY folder");

const priceOf = (tier) =>
  Object.entries(pricePerGbMonth).find(([t]) => t.toLowerCase() === tier.toLowerCase())?.[1];
const unpriced = new Set();

function ruleFor(folder) {
  const name = folder.toLowerCase();
  return ruleSet.rules.find((r) => r.match.includes(name)) ?? ruleSet.default;
}

const rows = [];
for (const { folder } of groups) {
  const rule = folder === "" ? null : ruleFor(folder);
  const deleteAfter = !rule ? null : rule.action === "expire" ? rule.days : rule.expireDays ?? null;
  const moveAfter = rule && rule.action !== "expire" ? rule.days : null;

  const isDelete = deleteAfter === null ? "false" : `age > ${Number(deleteAfter)}`;
  const isMove =
    moveAfter === null
      ? "false"
      : `NOT (${isDelete}) AND age > ${Number(moveAfter)} AND big_enough AND lower(tier) = lower(${lit(hotTier)})`;

  const parts = await query(`
    SELECT tier,
      COUNT(*)::DOUBLE AS files,
      SUM(size)::DOUBLE AS bytes,
      COALESCE(SUM(size) FILTER (WHERE ${isDelete}), 0)::DOUBLE AS delete_bytes,
      COUNT(*) FILTER (WHERE ${isDelete})::DOUBLE AS delete_files,
      COALESCE(SUM(size) FILTER (WHERE ${isMove}), 0)::DOUBLE AS move_bytes,
      COUNT(*) FILTER (WHERE ${isMove})::DOUBLE AS move_files
    FROM aged WHERE folder = ${lit(folder)}
    GROUP BY tier
  `);

  const t = { files: 0, bytes: 0, cost: 0, saving: 0, deleteBytes: 0, deleteFiles: 0, moveBytes: 0, moveFiles: 0 };
  for (const p of parts) {
    const price = priceOf(p.tier);
    if (price === undefined) unpriced.add(p.tier);
    t.files += p.files;
    t.bytes += p.bytes;
    t.cost += (p.bytes / GIB) * (price ?? 0);
    t.saving += (p.delete_bytes / GIB) * (price ?? 0);
    t.saving += (p.move_bytes / GIB) * (pricePerGbMonth[hotTier] - pricePerGbMonth[coldTier]);
    t.deleteBytes += p.delete_bytes;
    t.deleteFiles += p.delete_files;
    t.moveBytes += p.move_bytes;
    t.moveFiles += p.move_files;
  }
  const fee = feePer1000 === undefined ? null : (t.moveFiles / 1000) * feePer1000;
  rows.push({ folder, rule, ...t, fee });
}
rows.sort((a, b) => b.saving - a.saving);

console.log(`\n${config.label}`);
console.table(
  rows.map((r) => ({
    folder: r.folder || "(root, skipped)",
    files: r.files,
    total_gb: +(r.bytes / GIB).toFixed(2),
    move_gb: +(r.moveBytes / GIB).toFixed(2),
    DELETE_gb: +(r.deleteBytes / GIB).toFixed(2),
    DELETE_files: r.deleteFiles,
    monthly_cost: +r.cost.toFixed(2),
    monthly_saving: +r.saving.toFixed(2),
    one_time_fee: r.fee === null ? "not set" : +r.fee.toFixed(2),
  }))
);

const saving = rows.reduce((a, r) => a + r.saving, 0);
console.log(`Estimated saving: $${saving.toFixed(2)} per month (storage only)`);
if (feePer1000 === undefined) {
  console.log("Transition fees NOT included: add transitionPer1000 to providers.json");
} else {
  const fees = rows.reduce((a, r) => a + r.fee, 0);
  console.log(`One-time transition fees: $${fees.toFixed(2)}`);
  if (saving > 0) console.log(`Payback: ${(fees / saving).toFixed(1)} months`);
}
console.log("Not included: retrieval, early deletion fees, per-object overhead in archive tiers");
if (check.old_bytes > 0)
  console.log(`Old versions, snapshots and deleted files: ${(check.old_bytes / GIB).toFixed(2)} GB, not covered by these rules`);
if (unpriced.size) console.log(`WARNING: no price for ${[...unpriced].join(", ")} (counted as $0)`);

// ---- Lifecycle policy builders ----
const matchedByName = (folder) => ruleSet.rules.some((r) => r.match.includes(folder.toLowerCase()));
const stale = rows.filter(
  (r) => r.folder !== "" && (r.moveFiles + r.deleteFiles > 0 || matchedByName(r.folder))
);
function awsPolicy() {
  return {
    Rules: stale.map(({ folder, rule }) => {
      const base = { ID: `${rule.action}-${folder}`, Filter: { Prefix: `${folder}/` }, Status: "Enabled" };
      if (rule.action === "expire") return { ...base, Expiration: { Days: rule.days } };
      return {
        ...base,
        Transitions: [{ Days: rule.days, StorageClass: coldTier }],
        ...(rule.expireDays ? { Expiration: { Days: rule.expireDays } } : {}),
      };
    }),
  };
}

function azurePolicy() {
  return {
    rules: stale.map(({ folder, rule }) => {
      const after = (days) => ({ daysAfterModificationGreaterThan: days });
      const baseBlob =
        rule.action === "expire"
          ? { delete: after(rule.days) }
          : { tierToCold: after(rule.days), ...(rule.expireDays ? { delete: after(rule.expireDays) } : {}) };
      return {
        enabled: true,
        name: `${rule.action}-${folder}`.replace(/[^a-zA-Z0-9-]/g, "-"),
        type: "Lifecycle",
        definition: {
          actions: { baseBlob },
          filters: { blobTypes: ["blockBlob"], prefixMatch: [`${container}/${folder}/`] },
        },
      };
    }),
  };
}

const policy = provider === "azure" ? azurePolicy() : awsPolicy();
const policyFile = `lifecycle-policy-${provider}.json`;
fs.writeFileSync(policyFile, JSON.stringify(policy, null, 2));
console.log(`Wrote ${policyFile}`);