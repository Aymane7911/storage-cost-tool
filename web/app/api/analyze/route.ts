import { NextResponse } from "next/server";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { analyze } from "@/lib/analyze-core.mjs";
import providers from "@/config/providers.json";
import rules from "@/config/rules.json";
import { createNodeEngine } from "@/lib/engine-node.mjs";

export const runtime = "nodejs";

const MAX_BYTES = 100 * 1024 * 1024; // 100 MB for now

export async function POST(req: Request) {
  const form = await req.formData();
  const file = form.get("file");
  const provider = String(form.get("provider") ?? "aws");
  const container = String(form.get("container") ?? "").trim();

  if (!(file instanceof File)) {
    return NextResponse.json({ error: "No file uploaded" }, { status: 400 });
  }
  if (!file.name.toLowerCase().endsWith(".csv")) {
    return NextResponse.json({ error: "Please upload a .csv inventory file" }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: "File is too large (limit 100 MB)" }, { status: 413 });
  }
  if (provider !== "aws" && provider !== "azure") {
    return NextResponse.json({ error: "Unknown provider" }, { status: 400 });
  }
  if (provider === "azure" && !container) {
    return NextResponse.json({ error: "Enter the container name for Azure" }, { status: 400 });
  }

  // Save the upload to a temporary folder, analyze it, then delete it
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "inventory-"));
  const input = path.join(dir, "inventory.csv");
  try {
    await fs.writeFile(input, Buffer.from(await file.arrayBuffer()));
    const engine = await createNodeEngine();
const result = await analyze({
  provider,
  container: container || undefined,
  input: { kind: "csv", file: input },
  providers,
  rules,
  engine,
});
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Analysis failed";
    return NextResponse.json({ error: message }, { status: 422 });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}