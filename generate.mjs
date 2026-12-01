import fs from "node:fs";

const provider = process.argv[2] ?? "aws";
const folders = ["logs/app", "logs/old", "backups/2023", "backups/2024", "images/uploads", "tmp", "exports"];

const headers = {
  aws: "key,size_bytes,last_modified,storage_class",
  azure: "Name,Content-Length,Last-Modified,AccessTier",
};
const tier = provider === "azure" ? "Hot" : "STANDARD";

const rows = [headers[provider]];
for (let i = 0; i < 100000; i++) {
  const folder = folders[Math.floor(Math.random() * folders.length)];
  const size = Math.floor(Math.random() * 100_000_000);
  const daysAgo = Math.floor(Math.random() * 1000);
  const date = new Date(Date.now() - daysAgo * 86400000).toISOString();
  rows.push(`${folder}/file${i}.dat,${size},${date},${tier}`);
}

const file = `sample-inventory-${provider}.csv`;
fs.writeFileSync(file, rows.join("\n"));
console.log(`Wrote ${file}`);