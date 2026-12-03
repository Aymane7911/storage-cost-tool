import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const analyze = path.join(here, "analyze.mjs");
const validate = path.join(here, "validate-policy.mjs");

let dir;
const output = {};

const run = (script, args) =>
  execFileSync(process.execPath, [script, ...args], {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" },
  });

// Turn the console.table output into a list of rows
function parseTable(stdout) {
  const lines = stdout
  .replace(/\x1b\[[0-9;]*m/g, "")
  .split("\n")
  .filter((l) => l.startsWith("│"));
  const cells = (l) => l.split("│").slice(1, -1).map((c) => c.trim());
  const header = cells(lines[0]);
  return lines.slice(1).map((l) => {
    const row = Object.fromEntries(cells(l).map((c, i) => [header[i], c]));
    row.folder = row.folder.replace(/'/g, "");
    return row;
  });
}
const rowFor = (stdout, folder) => parseTable(stdout).find((r) => r.folder === folder);

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "storage-test-"));

  // Fixed prices and rules, so edits to your real files never break the test
  fs.writeFileSync(
    path.join(dir, "providers.json"),
    JSON.stringify({
      aws: {
        label: "AWS S3",
        hotTier: "STANDARD",
        coldTier: "GLACIER_IR",
        pricePerGbMonth: { STANDARD: 0.023, GLACIER_IR: 0.004 },
        columns: { key: "key", size: "size_bytes", modified: "last_modified" },
      },
      azure: {
        label: "Azure Blob Storage",
        hotTier: "Hot",
        coldTier: "Cold",
        pricePerGbMonth: { Hot: 0.018, Cold: 0.0036 },
        columns: { key: "Name", size: "Content-Length", modified: "Last-Modified" },
      },
    })
  );
  fs.writeFileSync(
    path.join(dir, "rules.json"),
    JSON.stringify({
      rules: [
        { match: ["tmp", "temp", "cache"], action: "expire", days: 30 },
        { match: ["logs", "log"], action: "transition", days: 90, expireDays: 730 },
        { match: ["backups", "backup"], action: "transition", days: 30 },
      ],
      default: { action: "transition", days: 365 },
    })
  );

  // 2020 is always old; 2099 is never old
  fs.writeFileSync(
    path.join(dir, "tiny-aws.csv"),
    [
      "key,size_bytes,last_modified,storage_class",
      "logs/a.dat,100000000000,2020-01-01T00:00:00.000Z,STANDARD",
      "logs/b.dat,100000000000,2099-01-01T00:00:00.000Z,STANDARD",
      "tmp/c.dat,50000000000,2099-01-01T00:00:00.000Z,STANDARD",
    ].join("\n")
  );
  fs.writeFileSync(
    path.join(dir, "tiny-azure.csv"),
    [
      "Name,Content-Length,Last-Modified,AccessTier",
      "logs/a.dat,100000000000,2020-01-01T00:00:00.000Z,Hot",
      "logs/b.dat,100000000000,2099-01-01T00:00:00.000Z,Hot",
      "tmp/c.dat,50000000000,2099-01-01T00:00:00.000Z,Hot",
    ].join("\n")
  );

  output.aws = run(analyze, ["aws", "my-container", "tiny-aws.csv"]);
  output.azure = run(analyze, ["azure", "my-container", "tiny-azure.csv"]);
});

after(() => fs.rmSync(dir, { recursive: true, force: true }));

const readPolicy = (name) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));

test("AWS: costs and savings match the hand calculation", () => {
  const logs = rowFor(output.aws, "logs");
  const tmp = rowFor(output.aws, "tmp");
  assert.equal(Number(logs.monthly_cost), 4.28);
  assert.equal(Number(logs.monthly_saving), 2.14);
  assert.equal(Number(logs.DELETE_files), 1);
  assert.equal(Number(tmp.monthly_cost), 1.07);
  assert.equal(Number(tmp.monthly_saving), 0);
  assert.match(output.aws, /Estimated saving: \$2\.14 per month/);
});

test("Azure: costs and savings match the hand calculation", () => {
  const logs = rowFor(output.azure, "logs");
  const tmp = rowFor(output.azure, "tmp");
  assert.equal(Number(logs.monthly_cost), 3.35);
  assert.equal(Number(logs.monthly_saving), 1.68);
  assert.equal(Number(logs.DELETE_files), 1);
  assert.equal(Number(tmp.monthly_cost), 0.84);
  assert.equal(Number(tmp.monthly_saving), 0);
  assert.match(output.azure, /Estimated saving: \$1\.68 per month/);
});

test("AWS policy: logs move at 90 days and expire at 730, tmp expires at 30", () => {
  const policy = readPolicy("lifecycle-policy-aws.json");
  assert.equal(policy.Rules.length, 2);
  const logs = policy.Rules.find((r) => r.ID === "transition-logs");
  assert.deepEqual(logs.Filter, { Prefix: "logs/" });
  assert.deepEqual(logs.Transitions, [{ Days: 90, StorageClass: "GLACIER_IR" }]);
  assert.deepEqual(logs.Expiration, { Days: 730 });
  const tmp = policy.Rules.find((r) => r.ID === "expire-tmp");
  assert.deepEqual(tmp.Expiration, { Days: 30 });
});

test("Azure policy: container prefix, cold tier and deletes are right", () => {
  const policy = readPolicy("lifecycle-policy-azure.json");
  assert.equal(policy.rules.length, 2);
  const logs = policy.rules.find((r) => r.name === "transition-logs");
  assert.deepEqual(logs.definition.filters.prefixMatch, ["my-container/logs/"]);
  assert.deepEqual(logs.definition.actions.baseBlob, {
    tierToCold: { daysAfterModificationGreaterThan: 90 },
    delete: { daysAfterModificationGreaterThan: 730 },
  });
  const tmp = policy.rules.find((r) => r.name === "expire-tmp");
  assert.deepEqual(tmp.definition.filters.prefixMatch, ["my-container/tmp/"]);
  assert.deepEqual(tmp.definition.actions.baseBlob, {
    delete: { daysAfterModificationGreaterThan: 30 },
  });
});

test("validator accepts both generated policies", () => {
  assert.match(run(validate, ["lifecycle-policy-aws.json"]), /OK: 2 rule/);
  assert.match(run(validate, ["lifecycle-policy-azure.json"]), /OK: 2 rule/);
});

test("validator rejects a broken policy", () => {
  const bad = { Rules: [{ ID: "x", Filter: { Prefix: "a/" }, Status: "On", Transitions: [] }] };
  fs.writeFileSync(path.join(dir, "bad.json"), JSON.stringify(bad));
  assert.throws(() => run(validate, ["bad.json"]));
});

test("unknown provider fails instead of guessing", () => {
  assert.throws(() => run(analyze, ["gcp"]));
});