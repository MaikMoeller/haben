import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { computeInvoice, EINGEBAUTE_LAYOUTS, layoutVarianten, layoutVorlagen } from "@haben/core";
import { describe, expect, it } from "vitest";
import { BEISPIEL_DATEIEN, BEISPIEL_PNG } from "./layout-beispiele.ts";
import { type QuoteDocument, quotePdfData } from "./quote.ts";
import { sampleDocument } from "./samples.ts";
import { compileWith, createCompiler, getCompiler, PACKAGE_DIR } from "./typst-compiler.ts";
import { templateInputs } from "./vorlage-eingaben.ts";

// Optionale und alternative Positionen sagen auf dem Blatt, dass sie nicht zur Angebotssumme zählen (#358): die eingebauten
// Layouts über kindLabel und labels.notInTotal, eigene nach Feldvertrag v1 über den ganzen Satz in tag.

const hasPoppler = spawnSync("pdftotext", ["-v"]).status === 0;

function pdfText(pdf: Uint8Array): string {
  const dir = mkdtempSync(join(tmpdir(), "haben-angebot-"));
  try {
    writeFileSync(join(dir, "beleg.pdf"), pdf);
    return execFileSync("pdftotext", ["-layout", join(dir, "beleg.pdf"), "-"], { encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function angebot() {
  const { seller, buyer, lines } = sampleDocument();
  const doc: QuoteDocument = {
    number: "AN-2026-007",
    issueDate: "2026-10-01",
    validUntil: "2026-10-31",
    seller,
    buyer,
    lines: [lines[0]!, { ...lines[1]!, position: 2, kind: "alternative" as const }, { ...lines[1]!, position: 3, kind: "optional" as const }],
    totals: computeInvoice([lines[0]!], "netto").totals,
  };
  return templateInputs(quotePdfData(doc), doc) as { look: object };
}

const vorkommen = (text: string) => text.replace(/\s+/g, " ").split("nicht in der Angebotssumme").length - 1;

describe.skipIf(!hasPoppler)("Angebot auf dem Blatt (#358)", () => {
  const vorlagen = new Map<string, Record<string, string>>();
  for (const layout of EINGEBAUTE_LAYOUTS) {
    for (const optionen of layoutVarianten(layout)) {
      const beleg = layoutVorlagen(layout, optionen).beleg;
      if (!vorlagen.has(beleg)) vorlagen.set(beleg, optionen);
    }
  }

  it.each([...vorlagen])("%s nennt bei Alternative und optionaler Position, dass sie nicht zählen", (vorlage, optionen) => {
    const daten = angebot();
    const pdf = compileWith(
      getCompiler(),
      join(PACKAGE_DIR, "templates", vorlage),
      { ...daten, look: { ...daten.look, options: optionen } },
      "2026-10-01",
      "Probe",
    );
    expect(vorkommen(pdfText(pdf))).toBe(2);
  });

  it("ein eigenes Layout nach Feldvertrag v1 nennt es weiter, ohne Änderung an der Vorlage", () => {
    const vorlage = join(PACKAGE_DIR, "templates", "kompatibel", "v1", "rechnung.typ");
    const typst = createCompiler(dirname(vorlage));
    const dateien = BEISPIEL_DATEIEN.map((datei) => join(dirname(vorlage), datei));
    for (const datei of dateien) typst.mapShadow(datei, Buffer.from(BEISPIEL_PNG));
    try {
      expect(vorkommen(pdfText(compileWith(typst, vorlage, angebot(), "2026-10-01", "Probe")))).toBe(2);
    } finally {
      for (const datei of dateien) typst.unmapShadow(datei);
    }
  });
});
