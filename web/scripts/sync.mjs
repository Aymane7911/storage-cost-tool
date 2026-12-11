import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, "..");
const root = path.resolve(web, "..");

const copies = [
  ["analyze-core.mjs", "lib/analyze-core.mjs"],
  ["providers.json", "config/providers.json"],
  ["rules.json", "config/rules.json"],
];

for (const [from, to] of copies) {
  const src = path.join(root, from);
  const dest = path.join(web, to);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (!fs.existsSync(src)) {
    console.log(`skipped ${from} (not found in the parent folder, using the committed copy)`);
    continue;
  }
  fs.copyFileSync(src, dest);
  console.log(`synced ${from} -> web/${to}`);
}

// ---- DuckDB-WASM files, served from /duckdb ----
const wasmDist = path.join(web, "node_modules/@duckdb/duckdb-wasm/dist");
const wasmFiles = [
  "duckdb-mvp.wasm",
  "duckdb-eh.wasm",
  "duckdb-browser-mvp.worker.js",
  "duckdb-browser-eh.worker.js",
];
const publicDir = path.join(web, "public/duckdb");
fs.mkdirSync(publicDir, { recursive: true });
for (const f of wasmFiles) {
  const src = path.join(wasmDist, f);
  if (!fs.existsSync(src)) {
    console.log(`WARNING: ${f} not found in @duckdb/duckdb-wasm/dist`);
    continue;
  }
  fs.copyFileSync(src, path.join(publicDir, f));
  console.log(`copied ${f} -> web/public/duckdb/`);
}