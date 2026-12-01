import fs from "node:fs";

const file = process.argv[2];
if (!file) {
  console.error("Usage: node validate-policy.mjs <policy-file.json>");
  process.exit(1);
}
const policy = JSON.parse(fs.readFileSync(file, "utf8")); // fails here if the JSON is invalid
const problems = [];

function validateAws(policy) {
  const validClasses = ["STANDARD_IA", "ONEZONE_IA", "INTELLIGENT_TIERING", "GLACIER", "GLACIER_IR", "DEEP_ARCHIVE"];
  if (!Array.isArray(policy.Rules) || policy.Rules.length === 0) {
    problems.push("Rules must be a non-empty list");
    return;
  }
  const ids = new Set();
  for (const [i, r] of policy.Rules.entries()) {
    const name = r.ID ?? `rule #${i + 1}`;
    if (!r.ID) problems.push(`${name}: missing ID`);
    if (ids.has(r.ID)) problems.push(`${name}: duplicate ID`);
    ids.add(r.ID);
    if (!["Enabled", "Disabled"].includes(r.Status)) problems.push(`${name}: Status must be Enabled or Disabled`);
    if (!r.Filter) problems.push(`${name}: missing Filter`);
    const hasAction = r.Transitions?.length || r.Expiration || r.AbortIncompleteMultipartUpload ||
      r.NoncurrentVersionTransitions || r.NoncurrentVersionExpiration;
    if (!hasAction) problems.push(`${name}: rule does nothing (no action)`);
    let last = 0;
    for (const t of r.Transitions ?? []) {
      if (!validClasses.includes(t.StorageClass)) problems.push(`${name}: unknown StorageClass "${t.StorageClass}"`);
      if (!Number.isInteger(t.Days) || t.Days < 0) problems.push(`${name}: Days must be a whole number`);
      last = Math.max(last, t.Days ?? 0);
    }
    if (r.Expiration?.Days !== undefined && r.Expiration.Days <= last) {
      problems.push(`${name}: Expiration days must be greater than the transition days`);
    }
  }
}

function validateAzure(policy) {
  if (!Array.isArray(policy.rules) || policy.rules.length === 0) {
    problems.push("rules must be a non-empty list");
    return;
  }
  if (policy.rules.length > 100) problems.push("Azure allows at most 100 rules");
  const names = new Set();
  for (const [i, r] of policy.rules.entries()) {
    const name = r.name ?? `rule #${i + 1}`;
    if (!r.name || !/^[a-zA-Z0-9-]{1,256}$/.test(r.name)) problems.push(`${name}: name must be 1-256 letters, digits or hyphens`);
    if (names.has(r.name)) problems.push(`${name}: duplicate name`);
    names.add(r.name);
    if (typeof r.enabled !== "boolean") problems.push(`${name}: enabled must be true or false`);
    if (r.type !== "Lifecycle") problems.push(`${name}: type must be "Lifecycle"`);

    const base = r.definition?.actions?.baseBlob;
    if (!base || Object.keys(base).length === 0) {
      problems.push(`${name}: no baseBlob action defined`);
    } else {
      const order = ["tierToCool", "tierToCold", "tierToArchive", "delete"];
      let last = -1;
      for (const key of order) {
        if (!base[key]) continue;
        const days = base[key].daysAfterModificationGreaterThan;
        if (!Number.isInteger(days) || days < 0) problems.push(`${name}: ${key} needs a whole number of days`);
        else {
          if (days <= last) problems.push(`${name}: ${key} days must be greater than the previous step`);
          last = days;
        }
      }
      for (const key of Object.keys(base)) {
        if (!order.includes(key)) problems.push(`${name}: unknown action "${key}"`);
      }
    }

    const f = r.definition?.filters;
    if (!f?.blobTypes?.length) problems.push(`${name}: filters.blobTypes is required`);
    for (const t of f?.blobTypes ?? []) {
      if (!["blockBlob", "appendBlob"].includes(t)) problems.push(`${name}: unknown blob type "${t}"`);
    }
    for (const p of f?.prefixMatch ?? []) {
      if (!p.includes("/")) problems.push(`${name}: prefix "${p}" must start with the container name, like "container/folder/"`);
    }
  }
}

if (policy.Rules) validateAws(policy);
else if (policy.rules) validateAzure(policy);
else problems.push('Unrecognized format: expected "Rules" (AWS) or "rules" (Azure)');

if (problems.length) {
  console.log("Problems found:");
  problems.forEach((p) => console.log(" -", p));
  process.exit(1);
}
const count = (policy.Rules ?? policy.rules).length;
console.log(`OK: ${count} rule(s) look valid (${policy.Rules ? "AWS" : "Azure"} format)`);