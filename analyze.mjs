import fs from "node:fs";
import { analyze } from "./analyze-core.mjs";

// Usage: node analyze.mjs aws|azure [container] [inventory.csv | manifest.json]
const [provider = "aws", container, input] = process.argv.slice(2);

try {
  const providers = JSON.parse(fs.readFileSync("providers.json", "utf8"));
  const rules = JSON.parse(fs.readFileSync("rules.json", "utf8"));
  const result = await analyze({ provider, container, input, providers, rules });

  console.log(`\n${result.label}`);
  console.table(
    result.rows.map((r) => ({
      folder: r.folder || "(root, skipped)",
      files: r.files,
      total_gb: +r.totalGb.toFixed(2),
      move_gb: +r.moveGb.toFixed(2),
      DELETE_gb: +r.deleteGb.toFixed(2),
      DELETE_files: r.deleteFiles,
      monthly_cost: +r.monthlyCost.toFixed(2),
      monthly_saving: +r.monthlySaving.toFixed(2),
      one_time_fee: r.oneTimeFee === null ? "not set" : +r.oneTimeFee.toFixed(2),
    }))
  );

  const t = result.totals;
  console.log(`Estimated saving: $${t.monthlySaving.toFixed(2)} per month (storage only)`);
  if (t.oneTimeFees === null) {
    console.log("Transition fees NOT included: add transitionPer1000 to providers.json");
  } else {
    console.log(`One-time transition fees: $${t.oneTimeFees.toFixed(2)}`);
    if (t.paybackMonths !== null) console.log(`Payback: ${t.paybackMonths.toFixed(1)} months`);
  }
  console.log("Not included: retrieval, early deletion fees, per-object overhead in archive tiers");
  if (result.oldVersionsGb > 0) {
    console.log(`Old versions, snapshots and deleted files: ${result.oldVersionsGb.toFixed(2)} GB, not covered by these rules`);
  }
  if (result.unpricedTiers.length) {
    console.log(`WARNING: no price for ${result.unpricedTiers.join(", ")} (counted as $0)`);
  }

  fs.writeFileSync(result.policyFile, JSON.stringify(result.policy, null, 2));
  console.log(`Wrote ${result.policyFile}`);
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exit(1);
}