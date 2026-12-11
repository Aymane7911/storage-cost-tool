"use client";

import { useEffect, useRef, useState } from "react";
import { analyze } from "@/lib/analyze-core.mjs";
import providers from "@/config/providers.json";
import rules from "@/config/rules.json";
import { buildReport } from "@/lib/report";

type Provider = "aws" | "azure";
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
  provider: Provider;
  label: string;
  rows: Row[];
  totals: { monthlySaving: number; oneTimeFees: number | null; paybackMonths: number | null };
  oldVersionsGb: number;
  unpricedTiers: string[];
  policy: unknown;
  policyFile: string;
};

const money = (n: number) => `$${n.toFixed(2)}`;

// Made-up data so anyone can try the tool without their own file
function makeSampleFile(provider: Provider) {
  const header =
    provider === "aws"
      ? "key,size_bytes,last_modified,storage_class"
      : "Name,Content-Length,Last-Modified,AccessTier";
  const tier = provider === "aws" ? "STANDARD" : "Hot";
  const folders = [
    { name: "logs", maxAge: 1000, size: 5e9 },
    { name: "backups", maxAge: 700, size: 20e9 },
    { name: "tmp", maxAge: 200, size: 2e9 },
    { name: "images", maxAge: 900, size: 1e9 },
    { name: "exports", maxAge: 500, size: 3e9 },
  ];
  const lines = [header];
  for (const f of folders) {
    for (let i = 0; i < 40; i++) {
      const age = ((i * 47) % f.maxAge) + 1;
      const date = new Date(Date.now() - age * 86400000).toISOString();
      const size = Math.round(f.size * (1 + (i % 5) / 5));
      lines.push(`${f.name}/file-${i}.dat,${size},${date},${tier}`);
    }
  }
  return new File([lines.join("\n")], `sample-${provider}.csv`, { type: "text/csv" });
}

// Illustrative only: relative storage price per GB for the card in the header
const ladder = [
  { label: "Hot tier", note: "Where data starts", width: 100, color: "bg-slate-400 dark:bg-slate-500" },
  { label: "Cold tier", note: "Rarely used data moves here", width: 20, color: "bg-blue-500" },
  { label: "Deleted", note: "Temp files and old logs expire", width: 2, color: "bg-emerald-500" },
];

function ThemeToggle() {
  function toggle() {
    const next = !document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem("theme", next ? "dark" : "light");
    } catch {
      /* storage can be blocked, the toggle still works for this visit */
    }
  }
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label="Switch between light and dark mode"
      className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white/70 text-slate-700 hover:bg-white dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-200 dark:hover:bg-slate-800"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-5 w-5 dark:hidden"
      >
        <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
      </svg>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="hidden h-5 w-5 dark:block"
      >
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
      </svg>
    </button>
  );
}

function RuleBadge({ rule }: { rule: Rule | null }) {
  if (!rule) return <span className="text-slate-400">skipped</span>;
  if (rule.action === "expire") {
    return (
      <span className="rounded bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700 dark:bg-red-950/60 dark:text-red-300">
        Delete after {rule.days} days
      </span>
    );
  }
  return (
    <span className="rounded bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
      Move after {rule.days} days
      {rule.expireDays ? `, delete after ${rule.expireDays}` : ""}
    </span>
  );
}

function Stat({
  label,
  value,
  note,
  green,
}: {
  label: string;
  value: string;
  note?: string;
  green?: boolean;
}) {
  return (
    <div
      className={`rounded-xl border p-5 ${
        green
          ? "border-green-200 bg-green-50 dark:border-green-900/60 dark:bg-green-950/40"
          : "border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
      }`}
    >
      <div
        className={`text-sm ${
          green ? "text-green-800 dark:text-green-300" : "text-slate-500 dark:text-slate-400"
        }`}
      >
        {label}
      </div>
      <div className={`mt-1 text-3xl font-bold ${green ? "text-green-900 dark:text-green-200" : ""}`}>
        {value}
      </div>
      {note && <div className="mt-1 text-sm text-slate-600 dark:text-slate-400">{note}</div>}
    </div>
  );
}

export default function Home() {
  const [provider, setProvider] = useState<Provider>("aws");
  const [container, setContainer] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [engine, setEngine] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [dragging, setDragging] = useState(false);
  const [copied, setCopied] = useState(false);
  const resultsRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (result) resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [result]);

  function warmUp() {
    setEngine("loading");
    import("@/lib/engine-browser")
      .then((m) => m.warmUp())
      .then(() => setEngine("ready"))
      .catch(() => setEngine("error"));
  }

  function pickFile(f: File | null) {
    setFile(f);
    setResult(null);
    setError(null);
    if (f) warmUp();
  }

  async function runAnalysis(input: File, prov: Provider, cont: string) {
    setLoading(true);
    setError(null);
    setResult(null);
    let session: { close: () => Promise<void> } | null = null;
    try {
      if (!input.name.toLowerCase().endsWith(".csv")) {
        throw new Error("Please choose a .csv inventory file");
      }
      if (prov === "azure" && !cont.trim()) {
        throw new Error("Enter the container name for Azure");
      }
      const { createBrowserEngine } = await import("@/lib/engine-browser");
      const s = await createBrowserEngine(input);
      session = s;
      const data = await analyze({
        provider: prov,
        container: cont.trim() || undefined,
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
    } finally {
      await session?.close().catch(() => {});
      setLoading(false);
    }
  }

  function runSample(prov: Provider) {
    const cont = prov === "azure" ? "demo-container" : container;
    setProvider(prov);
    if (prov === "azure") setContainer("demo-container");
    const sample = makeSampleFile(prov);
    setFile(sample);
    warmUp();
    void runAnalysis(sample, prov, cont);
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

  async function copyPolicy() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(result.policy, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Could not copy. Use the download button instead.");
    }
  }

  const totalCost = result ? result.rows.reduce((sum, r) => sum + r.monthlyCost, 0) : 0;
  const saving = result ? result.totals.monthlySaving : 0;
  const savingPct = totalCost > 0 ? Math.round((saving / totalCost) * 100) : 0;
  const maxCost = result ? Math.max(...result.rows.map((r) => r.monthlyCost), 0.0001) : 1;
  const hasDeletes = result
    ? result.rows.some((r) => r.rule && (r.rule.action === "expire" || r.rule.expireDays))
    : false;

  const card = "rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900";
  const outlineButton =
    "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800";

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <header className="relative overflow-hidden border-b border-slate-200 bg-linear-to-br from-blue-50 via-white to-emerald-50 dark:border-slate-800 dark:from-slate-900 dark:via-slate-950 dark:to-slate-900">
        <div
          className="pointer-events-none absolute inset-0 opacity-60 dark:opacity-30"
          style={{
            backgroundImage: "radial-gradient(circle at 1px 1px, rgba(100,116,139,0.35) 1px, transparent 0)",
            backgroundSize: "24px 24px",
          }}
        />
        <div className="relative mx-auto max-w-5xl px-6">
          <nav className="flex items-center justify-between py-5">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-linear-to-br from-blue-600 to-emerald-500 text-white shadow">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="h-5 w-5"
                >
                  <ellipse cx="12" cy="5" rx="8" ry="3" />
                  <path d="M4 5v6c0 1.66 3.58 3 8 3s8-1.34 8-3V5" />
                  <path d="M4 11v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6" />
                </svg>
              </span>
              <span className="font-semibold tracking-tight">Storage Cost Analyzer</span>
            </div>
            <div className="flex items-center gap-4">
              <a
                href="#guide"
                className="hidden text-sm font-medium text-slate-600 hover:text-slate-900 sm:block dark:text-slate-400 dark:hover:text-white"
              >
                Get an inventory file
              </a>
              <ThemeToggle />
            </div>
          </nav>

          <div className="grid items-center gap-10 py-12 md:grid-cols-2 md:py-16">
            <div>
              
              <h1 className="mt-5 text-4xl font-bold leading-tight tracking-tight sm:text-5xl">
                Find the cloud storage you{" "}
                <span className="bg-linear-to-r from-blue-600 to-emerald-500 bg-clip-text text-transparent dark:from-blue-400 dark:to-emerald-400">
                  pay for but never use
                </span>
              </h1>
              <p className="mt-4 max-w-xl text-lg text-slate-600 dark:text-slate-400">
                Upload an inventory of your S3 bucket or Azure container. Get an estimate of the
                monthly savings and a lifecycle policy you can apply.
              </p>
              <div className="mt-7 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => runSample("aws")}
                  className="rounded-lg bg-blue-600 px-5 py-2.5 font-medium text-white shadow hover:bg-blue-500 disabled:opacity-50"
                >
                  Try it with sample data
                </button>
                <a
                  href="#analyze"
                  className="rounded-lg border border-slate-300 bg-white/70 px-5 py-2.5 font-medium hover:bg-white dark:border-slate-700 dark:bg-slate-800/70 dark:hover:bg-slate-800"
                >
                  Analyze my own file
                </a>
              </div>
              <ul className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-sm text-slate-600 dark:text-slate-400">
                {["Your file is never uploaded", "AWS S3 and Azure Blob", "Ready-to-apply policy"].map(
                  (t) => (
                    <li key={t} className="flex items-center gap-1.5">
                      <span className="text-emerald-600 dark:text-emerald-400">&#10003;</span>
                      {t}
                    </li>
                  )
                )}
              </ul>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white/80 p-6 shadow-lg backdrop-blur dark:border-slate-800 dark:bg-slate-900/80">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                How the savings happen
              </p>
              <div className="mt-5 space-y-5">
                {ladder.map((l) => (
                  <div key={l.label}>
                    <div className="flex items-baseline justify-between text-sm">
                      <span className="font-medium">{l.label}</span>
                      <span className="text-slate-500 dark:text-slate-400">{l.note}</span>
                    </div>
                    <div className="mt-1.5 h-3 w-full rounded-full bg-slate-100 dark:bg-slate-800">
                      <div className={`h-3 rounded-full ${l.color}`} style={{ width: `${l.width}%` }} />
                    </div>
                  </div>
                ))}
              </div>
              <p className="mt-5 text-xs text-slate-500 dark:text-slate-400">
                Relative storage price per GB. Illustrative, based on typical list prices.
              </p>
            </div>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-5xl space-y-10 px-6 py-10">
        <form
          id="analyze"
          onSubmit={(e) => {
            e.preventDefault();
            if (file) void runAnalysis(file, provider, container);
          }}
          className="scroll-mt-6 rounded-xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <span className="text-sm font-medium">Provider</span>
              <div className="mt-2 inline-flex rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
                {(["aws", "azure"] as const).map((p) => (
                  <button
                    type="button"
                    key={p}
                    onClick={() => setProvider(p)}
                    className={`rounded-md px-4 py-1.5 text-sm font-medium ${
                      provider === p
                        ? "bg-white text-slate-900 shadow dark:bg-slate-700 dark:text-white"
                        : "text-slate-600 dark:text-slate-400"
                    }`}
                  >
                    {p === "aws" ? "AWS S3" : "Azure Blob"}
                  </button>
                ))}
              </div>
            </div>
            {provider === "azure" && (
              <label className="block text-sm font-medium">
                Container name
                <input
                  value={container}
                  onChange={(e) => setContainer(e.target.value)}
                  placeholder="my-container"
                  className="mt-2 block w-full rounded-lg border border-slate-300 bg-white p-2 font-normal dark:border-slate-700 dark:bg-slate-950"
                />
                <span className="mt-1 block text-xs font-normal text-slate-500 dark:text-slate-400">
                  Used to build the prefix in the policy.
                </span>
              </label>
            )}
          </div>

          <label
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              pickFile(e.dataTransfer.files?.[0] ?? null);
            }}
            className={`mt-5 flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed px-6 py-10 text-center ${
              dragging
                ? "border-blue-500 bg-blue-50 dark:bg-blue-950/40"
                : "border-slate-300 bg-slate-50 hover:border-slate-400 dark:border-slate-700 dark:bg-slate-950/50 dark:hover:border-slate-500"
            }`}
          >
            <span className="font-medium">
              {file ? file.name : "Drop your inventory CSV here, or click to choose"}
            </span>
            <span className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              {file
                ? `${(file.size / 1024 / 1024).toFixed(1)} MB`
                : "It is analyzed on your computer and never uploaded"}
            </span>
            <input
              type="file"
              accept=".csv"
              className="hidden"
              onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
            />
          </label>

          <div className="mt-5 flex flex-wrap items-center gap-4">
            <button
              type="submit"
              disabled={!file || loading}
              className="rounded-lg bg-blue-600 px-5 py-2.5 font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {loading ? "Analyzing..." : "Analyze"}
            </button>
            {engine === "loading" && (
              <span className="text-sm text-slate-500 dark:text-slate-400">
                Loading the analysis engine (about 35 MB, first time only)...
              </span>
            )}
            {engine === "ready" && (
              <span className="text-sm text-green-700 dark:text-green-400">Engine ready</span>
            )}
            {engine === "error" && (
              <span className="text-sm text-red-700 dark:text-red-400">
                Could not load the engine. Reload the page.
              </span>
            )}
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4 text-sm text-slate-600 dark:border-slate-800 dark:text-slate-400">
            <span>No file yet? Try made-up sample data:</span>
            <button
              type="button"
              disabled={loading}
              onClick={() => runSample("aws")}
              className="rounded border border-slate-300 px-3 py-1 font-medium hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              AWS sample
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => runSample("azure")}
              className="rounded border border-slate-300 px-3 py-1 font-medium hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              Azure sample
            </button>
          </div>
        </form>

        {error && (
          <div className="rounded-lg border border-red-300 bg-red-50 p-4 text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
            {error}
          </div>
        )}

        {result && (
          <section ref={resultsRef} className="scroll-mt-6 space-y-8">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-2xl font-bold">Results for {result.label}</h2>
              <div className="flex gap-2">
                <button onClick={() => buildReport(result)} className={outlineButton}>
                  Download PDF report
                </button>
                <button
                  onClick={downloadPolicy}
                  className="rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
                >
                  Download policy
                </button>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <Stat label="Current monthly cost" value={money(totalCost)} />
              <Stat
                green
                label="Estimated monthly saving"
                value={money(saving)}
                note={`${savingPct}% of current cost, about ${money(saving * 12)} per year`}
              />
              <Stat
                label="One-time transition fees"
                value={result.totals.oneTimeFees === null ? "not set" : money(result.totals.oneTimeFees)}
              />
            </div>

            <div className={`overflow-x-auto ${card}`}>
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Folder</th>
                    <th className="px-4 py-3">Rule</th>
                    <th className="px-4 py-3">Files</th>
                    <th className="px-4 py-3">Size (GB)</th>
                    <th className="px-4 py-3">Move / delete (GB)</th>
                    <th className="px-4 py-3">Cost / mo</th>
                    <th className="px-4 py-3">Saving / mo</th>
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((r) => (
                    <tr
                      key={r.folder || "(root)"}
                      className="border-b border-slate-100 last:border-0 dark:border-slate-800"
                    >
                      <td className="px-4 py-3 font-mono">{r.folder || "(root)"}</td>
                      <td className="px-4 py-3">
                        <RuleBadge rule={r.rule} />
                      </td>
                      <td className="px-4 py-3">{r.files}</td>
                      <td className="px-4 py-3">{r.totalGb.toFixed(2)}</td>
                      <td className="px-4 py-3">
                        {r.moveGb.toFixed(2)} / {r.deleteGb.toFixed(2)}
                      </td>
                      <td className="min-w-40 px-4 py-3">
                        <div>{money(r.monthlyCost)}</div>
                        <div className="mt-1 h-2 w-full rounded bg-slate-100 dark:bg-slate-800">
                          <div
                            className="h-2 rounded bg-slate-400 dark:bg-slate-600"
                            style={{ width: `${(r.monthlyCost / maxCost) * 100}%` }}
                          >
                            <div
                              className="h-2 rounded bg-green-500"
                              style={{
                                width: `${
                                  r.monthlyCost > 0
                                    ? Math.min(100, (r.monthlySaving / r.monthlyCost) * 100)
                                    : 0
                                }%`,
                              }}
                            />
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 font-medium text-green-700 dark:text-green-400">
                        {money(r.monthlySaving)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="-mt-4 text-xs text-slate-500 dark:text-slate-400">
              In the Cost column, the grey bar shows each folder relative to the biggest one, and the
              green part is the share that could be saved.
            </p>

            <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200">
              <p>
                Estimates only. File age is based on the last-modified date, not on how often a file
                is read. Not included: retrieval fees, early deletion fees and per-object overhead in
                archive tiers.
              </p>
              {result.oldVersionsGb > 0 && (
                <p>
                  Old versions, snapshots and deleted files: {result.oldVersionsGb.toFixed(2)} GB, not
                  covered by these rules.
                </p>
              )}
              {result.unpricedTiers.length > 0 && (
                <p className="font-medium text-red-700 dark:text-red-300">
                  No price found for: {result.unpricedTiers.join(", ")} (counted as $0).
                </p>
              )}
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-xl font-semibold">Lifecycle policy</h3>
                <button onClick={copyPolicy} className={outlineButton}>
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
              {hasDeletes && (
                <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200">
                  This policy contains delete rules. Deleted data cannot be recovered, so review every
                  rule first.
                </div>
              )}
              <pre className="mt-3 max-h-96 overflow-auto rounded-lg bg-slate-900 p-4 text-xs text-slate-100 dark:bg-black/60 dark:ring-1 dark:ring-slate-800">
                {JSON.stringify(result.policy, null, 2)}
              </pre>
              <details className="mt-3 text-sm text-slate-700 dark:text-slate-300">
                <summary className="cursor-pointer font-medium">How to apply it</summary>
                <p className="mt-2">
                  Applying a policy replaces your existing lifecycle rules. Back up the current rules,
                  merge them, and test on a non-production bucket first.
                </p>
                <pre className="mt-2 overflow-auto rounded bg-slate-100 p-3 text-xs dark:bg-slate-800">
                  {result.provider === "azure"
                    ? `az storage account management-policy create --account-name YOUR-ACCOUNT --resource-group YOUR-GROUP --policy "@${result.policyFile}"`
                    : `aws s3api put-bucket-lifecycle-configuration --bucket YOUR-BUCKET --lifecycle-configuration file://${result.policyFile}`}
                </pre>
              </details>
            </div>
          </section>
        )}

        <section id="guide" className="scroll-mt-6">
          <h2 className="text-2xl font-bold">Where do I get an inventory file?</h2>
          <div className="mt-4 space-y-3">
            <details className={`${card} p-4`}>
              <summary className="cursor-pointer font-medium">Azure Blob Storage</summary>
              <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-slate-700 dark:text-slate-300">
                <li>In the Azure portal, open your storage account.</li>
                <li>Under Data management, choose Blob inventory, then Add rule.</li>
                <li>Pick a destination container, choose CSV, and set the schedule to daily.</li>
                <li>
                  Include the fields Name, Content-Length, Last-Modified and AccessTier. A prefix filter
                  for one container keeps the file names clear.
                </li>
                <li>
                  The first report can take up to a day. Download the .csv file from the destination
                  container and drop it above.
                </li>
              </ol>
            </details>
            <details className={`${card} p-4`}>
              <summary className="cursor-pointer font-medium">AWS S3</summary>
              <div className="mt-3 space-y-2 text-sm text-slate-700 dark:text-slate-300">
                <p>
                  This page reads a plain CSV with a header row and the columns key, size_bytes,
                  last_modified and storage_class.
                </p>
                <p>
                  S3 Inventory reports are delivered as compressed files with a manifest, which this
                  page cannot read yet. Support is planned.
                </p>
              </div>
            </details>
          </div>
        </section>

        <footer className="border-t border-slate-200 pt-6 text-sm text-slate-500 dark:border-slate-800 dark:text-slate-400">
          Early version, tested on sample data. Costs use approximate list prices, so check them
          against your own bill. Not affiliated with AWS or Microsoft. Always test a lifecycle policy
          on a non-production bucket first.
        </footer>
      </div>
    </main>
  );
}