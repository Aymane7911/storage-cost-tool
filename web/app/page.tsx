"use client";

import { useState } from "react";
import { buildReport } from "@/lib/report";
import { analyze } from "@/lib/analyze-core.mjs";
import providers from "@/config/providers.json";
import rules from "@/config/rules.json";

type Rule = { action: string; days: number; expireDays?: number };
type Row = {
  folder: string;
  rule: Rule | null;
  files: number;
  totalGb: number;
  moveGb: number;
  moveFiles: number;
  deleteGb: number;
  deleteFiles: number;
  monthlyCost: number;
  monthlySaving: number;
  oneTimeFee: number | null;
};
type Result = {
  label: string;
  rows: Row[];
  totals: { monthlySaving: number; oneTimeFees: number | null; paybackMonths: number | null };
  oldVersionsGb: number;
  unpricedTiers: string[];
  policy: unknown;
  policyFile: string;
};

const money = (n: number) => `$${n.toFixed(2)}`;

function describeRule(rule: Rule | null) {
  if (!rule) return "skipped";
  if (rule.action === "expire") return `delete after ${rule.days} days`;
  const move = `move after ${rule.days} days`;
  return rule.expireDays ? `${move}, delete after ${rule.expireDays}` : move;
}

export default function Home() {
  const [provider, setProvider] = useState<"aws" | "azure">("aws");
  const [container, setContainer] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  async function onSubmit(e: React.FormEvent) {
  e.preventDefault();
  if (!file) return;
  setLoading(true);
  setError(null);
  setResult(null);
  let session: { close: () => Promise<void> } | null = null;
  try {
    if (!file.name.toLowerCase().endsWith(".csv")) {
      throw new Error("Please choose a .csv inventory file");
    }
    if (provider === "azure" && !container.trim()) {
      throw new Error("Enter the container name for Azure");
    }
    // Loaded only in the browser, and only when needed
    const { createBrowserEngine } = await import("@/lib/engine-browser");
    const s = await createBrowserEngine(file);
    session = s;
    const data = await analyze({
      provider,
      container: container.trim() || undefined,
      input: { kind: "csv", file: s.fileName },
      providers,
      rules,
      engine: s.engine,
    });
    setResult(data as unknown as Result);
  } catch (err) {
  const message = err instanceof Error ? err.message : "Something went wrong";
  setError(
    /memory/i.test(message)
      ? "This file is too large for your browser to analyze. Try a smaller inventory, for example one container or one prefix at a time."
      : message
  );
}finally {
    await session?.close().catch(() => {});
    setLoading(false);
  }
}

  function downloadPolicy() {
    if (!result) return;
    const blob = new Blob([JSON.stringify(result.policy, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = result.policyFile;
    a.click();
    URL.revokeObjectURL(url);
  }

  const totalCost = result ? result.rows.reduce((sum, r) => sum + r.monthlyCost, 0) : 0;

  return (
    <main className="min-h-screen bg-white text-gray-900">
      <div className="mx-auto max-w-5xl px-6 py-10">
        <h1 className="text-3xl font-bold">Storage cost analyzer</h1>
        <p className="mt-2 text-gray-600">
          Upload a storage inventory file to find stale data, estimate monthly savings, and get a
          ready-to-use lifecycle policy.
        </p>

        <form onSubmit={onSubmit} className="mt-8 space-y-4 rounded-lg border border-gray-200 p-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-sm font-medium">
              Provider
              <select
                value={provider}
                onChange={(e) => setProvider(e.target.value as "aws" | "azure")}
                className="mt-1 block w-full rounded border border-gray-300 bg-white p-2"
              >
                <option value="aws">AWS S3</option>
                <option value="azure">Azure Blob Storage</option>
              </select>
            </label>
            {provider === "azure" && (
              <label className="block text-sm font-medium">
                Container name
                <input
                  value={container}
                  onChange={(e) => setContainer(e.target.value)}
                  placeholder="my-container"
                  className="mt-1 block w-full rounded border border-gray-300 bg-white p-2"
                />
              </label>
            )}
          </div>

          <label className="block text-sm font-medium">
            Inventory file (.csv)
            <input
              type="file"
              accept=".csv"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="mt-1 block w-full text-sm"
            />
          </label>

          <button
            type="submit"
            disabled={!file || loading}
            className="rounded bg-blue-600 px-4 py-2 font-medium text-white disabled:opacity-50"
          >
            {loading ? "Analyzing... (the first run downloads a ~35 MB engine)" : "Analyze"}
          </button>
        </form>
        <p className="mt-2 text-sm text-gray-500">
  Your file is analyzed in your browser. It is never uploaded.
</p>

        {error && (
          <div className="mt-6 rounded border border-red-300 bg-red-50 p-4 text-red-800">{error}</div>
        )}

        {result && (
          <section className="mt-10 space-y-8">
          <div className="flex justify-end">
  <button
    onClick={() => buildReport(result)}
    className="rounded border border-gray-300 px-3 py-1.5 text-sm font-medium"
  >
    Download PDF report
  </button>
</div>
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="rounded-lg border border-gray-200 p-4">
                <div className="text-sm text-gray-500">Current monthly cost</div>
                <div className="text-2xl font-bold">{money(totalCost)}</div>
              </div>
              <div className="rounded-lg border border-green-300 bg-green-50 p-4">
                <div className="text-sm text-green-800">Estimated monthly saving</div>
                <div className="text-2xl font-bold text-green-900">
                  {money(result.totals.monthlySaving)}
                </div>
              </div>
              <div className="rounded-lg border border-gray-200 p-4">
                <div className="text-sm text-gray-500">One-time transition fees</div>
                <div className="text-2xl font-bold">
                  {result.totals.oneTimeFees === null ? "not set" : money(result.totals.oneTimeFees)}
                </div>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-gray-300 text-gray-600">
                  <tr>
                    <th className="py-2 pr-4">Folder</th>
                    <th className="pr-4">Rule</th>
                    <th className="pr-4">Files</th>
                    <th className="pr-4">Size (GB)</th>
                    <th className="pr-4">To move (GB)</th>
                    <th className="pr-4">To delete (GB)</th>
                    <th className="pr-4">Cost / mo</th>
                    <th>Saving / mo</th>
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((r) => (
                    <tr key={r.folder || "(root)"} className="border-b border-gray-100">
                      <td className="py-2 pr-4 font-mono">{r.folder || "(root)"}</td>
                      <td className="pr-4">{describeRule(r.rule)}</td>
                      <td className="pr-4">{r.files}</td>
                      <td className="pr-4">{r.totalGb.toFixed(2)}</td>
                      <td className="pr-4">{r.moveGb.toFixed(2)}</td>
                      <td className="pr-4">{r.deleteGb.toFixed(2)}</td>
                      <td className="pr-4">{money(r.monthlyCost)}</td>
                      <td className="font-medium">{money(r.monthlySaving)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="space-y-1 text-sm text-gray-600">
              <p>
                Estimates only. Not included: retrieval fees, early deletion fees and per-object
                overhead in archive tiers. Delete rules permanently remove data.
              </p>
              {result.oldVersionsGb > 0 && (
                <p>
                  Old versions, snapshots and deleted files: {result.oldVersionsGb.toFixed(2)} GB, not
                  covered by these rules.
                </p>
              )}
              {result.unpricedTiers.length > 0 && (
                <p className="text-red-700">
                  No price found for: {result.unpricedTiers.join(", ")} (counted as $0).
                </p>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between">
                <h2 className="text-xl font-semibold">Lifecycle policy</h2>
                <button
                  onClick={downloadPolicy}
                  className="rounded bg-gray-900 px-3 py-1.5 text-sm font-medium text-white"
                >
                  Download {result.policyFile}
                </button>
              </div>
              <p className="mt-1 text-sm text-gray-600">
                Applying a policy replaces your existing lifecycle rules. Merge them first, and test on
                a non-production bucket.
              </p>
              <pre className="mt-3 max-h-96 overflow-auto rounded bg-gray-100 p-4 text-xs">
                {JSON.stringify(result.policy, null, 2)}
              </pre>
            </div>
          </section>
        )}
      </div>
    </main>
  );
}