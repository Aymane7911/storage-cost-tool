import fs from "node:fs";
import zlib from "node:zlib";

// Makes a fake S3 Inventory report (manifest.json + gzipped, headerless CSV files)
// and the SAME data as one plain CSV, so both input paths can be compared.
const outDir = "fake-s3-inventory";
fs.mkdirSync(outDir, { recursive: true });

const folders = ["logs", "backups", "tmp", "images", "exports", "my docs"]; // the space tests URL decoding
const now = Date.now();
const objects = [];

for (let i = 0; i < 20000; i++) {
  const folder = folders[i % folders.length];
  const ageDays = ((i * 37) % 1000) + 1;
  const size = i % 25 === 0 ? 1000 : 50_000_000 + (i % 7) * 20_000_000; // every 25th file is tiny
  objects.push({
    key: `${folder}/part-${i % 50}/file ${i}.dat`,
    size,
    modified: new Date(now - ageDays * 86400000).toISOString(),
  });
}
// a file at the bucket root, which no rule should touch
objects.push({ key: "readme.txt", size: 2000, modified: new Date(now - 800 * 86400000).toISOString() });

// S3 writes spaces as "+" and escapes other special characters in CSV inventories
const encodeKey = (key) =>
  key
    .split("/")
    .map((part) => encodeURIComponent(part).replace(/%20/g, "+"))
    .join("/");

const half = Math.ceil(objects.length / 2);
const parts = [objects.slice(0, half), objects.slice(half)];

const files = parts.map((part, i) => {
  const csv =
    part
      .map((o) => `"my-bucket","${encodeKey(o.key)}","${o.size}","${o.modified}","STANDARD"`)
      .join("\n") + "\n";
  const gz = zlib.gzipSync(csv);
  fs.writeFileSync(`${outDir}/part-${i}.csv.gz`, gz);
  return { key: `inventory/my-bucket/data/part-${i}.csv.gz`, size: gz.length, MD5checksum: "" };
});

fs.writeFileSync(
  `${outDir}/manifest.json`,
  JSON.stringify(
    {
      sourceBucket: "my-bucket",
      destinationBucket: "arn:aws:s3:::my-inventory",
      version: "2016-11-30",
      creationTimestamp: String(now),
      fileFormat: "CSV",
      fileSchema: "Bucket, Key, Size, LastModifiedDate, StorageClass",
      files,
    },
    null,
    2
  )
);

const plain = [
  "key,size_bytes,last_modified,storage_class",
  ...objects.map((o) => `${o.key},${o.size},${o.modified},STANDARD`),
];
fs.writeFileSync("fake-s3-plain.csv", plain.join("\n"));

console.log(`Wrote ${outDir}/manifest.json, 2 data files, and fake-s3-plain.csv (${objects.length} objects)`);