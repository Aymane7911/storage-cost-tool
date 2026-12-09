import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, "..");
const root = path.resolve(web, "..");

const copies = [
  ["analyze-core.mjs", "lib/analyze-core.mjs"],
  ["engine-node.mjs", "lib/engine-node.mjs"],
  ["providers.json", "config/providers.json"],
  ["rules.json", "config/rules.json"],
];

for (const [from, to] of copies) {
  const dest = path.join(web, to);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(root, from), dest);
  console.log(`synced ${from} -> web/${to}`);
}