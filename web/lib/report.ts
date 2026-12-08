type Rule = { action: string; days: number; expireDays?: number };
type Row = {
  folder: string;
  rule: Rule | null;
  files: number;
  totalGb: number;
  moveGb: number;
  deleteGb: number;
  monthlyCost: number;
  monthlySaving: number;
};
export type ReportData = {
  label: string;
  rows: Row[];
  totals: { monthlySaving: number; oneTimeFees: number | null; paybackMonths: number | null };
  oldVersionsGb: number;
  unpricedTiers: string[];
};

const money = (n: number) => `$${n.toFixed(2)}`;

function describeRule(rule: Rule | null) {
  if (!rule) return "skipped";
  if (rule.action === "expire") return `delete after ${rule.days} days`;
  const move = `move after ${rule.days} days`;
  return rule.expireDays ? `${move}, delete after ${rule.expireDays}` : move;
}

export async function buildReport(data: ReportData) {
  // Loaded only when the button is clicked, so it never runs on the server
  const { default: jsPDF } = await import("jspdf");
  const { default: autoTable } = await import("jspdf-autotable");

  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
  const margin = 40;
  let y = 50;

  doc.setFontSize(20);
  doc.text("Storage cost report", margin, y);
  y += 22;
  doc.setFontSize(11);
  doc.setTextColor(100);
  doc.text(`${data.label} - generated ${new Date().toLocaleDateString("en-GB")}`, margin, y);
  doc.setTextColor(0);

  const totalCost = data.rows.reduce((sum, r) => sum + r.monthlyCost, 0);
  y += 30;
  doc.setFontSize(12);
  doc.text(`Current monthly cost: ${money(totalCost)}`, margin, y);
  y += 18;
  doc.text(`Estimated monthly saving: ${money(data.totals.monthlySaving)}`, margin, y);
  y += 18;
  const fees =
    data.totals.oneTimeFees === null ? "not set" : money(data.totals.oneTimeFees);
  doc.text(`One-time transition fees: ${fees}`, margin, y);

  autoTable(doc, {
    startY: y + 20,
    head: [["Folder", "Rule", "Files", "Size (GB)", "To move (GB)", "To delete (GB)", "Cost / mo", "Saving / mo"]],
    body: data.rows.map((r) => [
      r.folder || "(root, skipped)",
      describeRule(r.rule),
      String(r.files),
      r.totalGb.toFixed(2),
      r.moveGb.toFixed(2),
      r.deleteGb.toFixed(2),
      money(r.monthlyCost),
      money(r.monthlySaving),
    ]),
    styles: { fontSize: 9 },
    headStyles: { fillColor: [31, 41, 55] },
    margin: { left: margin, right: margin },
  });

  const table = doc as unknown as { lastAutoTable: { finalY: number } };
  let ny = table.lastAutoTable.finalY + 28;

  const notes = [
    "Estimates only, based on the inventory file provided and the list prices configured in the tool.",
    "Age is measured from the last-modified date, not the last read. Objects that are still read may not be good candidates.",
    "Not included: retrieval fees, early deletion fees and per-object overhead in archive tiers.",
    "Delete rules permanently remove data. Review every rule before applying it.",
    "Applying a lifecycle policy replaces the existing rules. Back up the current rules first and test on a non-production bucket.",
  ];
  if (data.oldVersionsGb > 0) {
    notes.push(
      `Old versions, snapshots and deleted files: ${data.oldVersionsGb.toFixed(2)} GB, not covered by these rules.`
    );
  }
  if (data.unpricedTiers.length > 0) {
    notes.push(`No price found for: ${data.unpricedTiers.join(", ")} (counted as $0).`);
  }

  doc.setFontSize(10);
  doc.setTextColor(60);
  for (const note of notes) {
    const lines = doc.splitTextToSize(`- ${note}`, 760);
    if (ny + lines.length * 13 > 560) {
      doc.addPage();
      ny = 50;
    }
    doc.text(lines, margin, ny);
    ny += lines.length * 13 + 4;
  }

  doc.save("storage-cost-report.pdf");
}