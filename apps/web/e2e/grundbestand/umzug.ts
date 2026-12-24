import { zipSync } from "fflate";
import { readFileSync } from "node:fs";
import { YEAR } from "../daten.ts";

/** Kleine Sicherung, wie sie lexware-sicherung.js herunterlädt: eine Rechnung mit PDF, eine offene Ausgabe und eine Privateinlage ohne Beleg */
export function webBackupZip({ artikel = false } = {}): Uint8Array {
  const fixture = (name: string) =>
    JSON.parse(readFileSync(new URL(`../../../../packages/import/test-fixtures/lexoffice-web/${name}`, import.meta.url), "utf8"));
  const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  const sales = fixture("sales-invoice.json");
  const purchase = fixture("purchase-gross.json");
  const privat = fixture("financial-private.json");
  const pdfPath = `dateien/${sales.list.entityId}/1-Rechnung_RE0042.pdf`;
  // Die Ausgabe bringt eine Datei mit, damit sie sich als offener Posten übernehmen lässt
  const purchasePath = `dateien/${purchase.list.entityId}/1-2025-4711.pdf`;
  return zipSync({
    "manifest.json": json({ format: "haben-lexware-web", version: artikel ? 3 : 1, part: 1, createdAt: new Date().toISOString(), failed: [] }),
    "kontakte.json": json(fixture("contacts.json")),
    ...(artikel && { "artikel.json": json(fixture("materials.json")) }),
    [`belege/${sales.list.entityId}.json`]: json({
      ...sales,
      files: [{ path: pdfPath, role: "pdf", mimeType: "application/pdf", filename: "Rechnung_RE0042.pdf" }],
    }),
    [`belege/${purchase.list.entityId}.json`]: json({
      ...purchase,
      files: [{ path: purchasePath, role: "anhang", mimeType: "application/pdf", filename: "2025-4711.pdf" }],
    }),
    [`belege/${privat.list.entityId}.json`]: json({ ...privat, files: [] }),
    [pdfPath]: new TextEncoder().encode("%PDF-1.4\n%%EOF\n"),
    [purchasePath]: new TextEncoder().encode("%PDF-1.4\n% 2025-4711\n%%EOF\n"),
  });
}

/** Stichtag der alten Buchhaltung beim Umzug: 30.12. des Vorjahrs, gebucht wird am 31.12. */
export const UMZUG_STICHTAG = `${YEAR - 1}-12-30`;

/** Sicherung aus der Lexware-Oberfläche einspielen und die offene Ausgabe 2025-4711 zum Stichtag übernehmen */
export async function lexwareUmzug(actor: string): Promise<void> {
  const { openLegacyItems, startWebImport, takeOverLegacyItem } = await import("../../src/server/modules/archiv/index.ts");
  await startWebImport(actor, [{ name: "lexware-sicherung-teil-01.zip", bytes: webBackupZip() }], { wait: true });
  const posten = (await openLegacyItems(UMZUG_STICHTAG)).find((p) => p.number === "2025-4711");
  if (!posten) throw new Error("Offener Posten 2025-4711 fehlt nach dem Umzug");
  await takeOverLegacyItem(actor, posten.id, UMZUG_STICHTAG);
}
