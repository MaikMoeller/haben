import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { MAX_BRIEFPAPIER_PDF_BYTES, MAX_BRIEFPAPIER_PDF_OBJEKTE, MAX_BRIEFPAPIER_PDF_SEITEN, pruefeBriefpapierPdf } from "./briefpapier-pdf-pruefung.ts";

describe("Grenzen der PDF-Prüfung", () => {
  it("lehnt eine Eingabe über 2 MB vor dem Parsen ab", async () => {
    const result = await pruefeBriefpapierPdf(new Uint8Array(MAX_BRIEFPAPIER_PDF_BYTES + 1));

    expect(result.geeignet).toBe(false);
    expect(result.gruende).toContain("Das PDF darf höchstens 2 MB groß sein.");
  });

  it("bricht vor der Inhaltsprüfung bei zu vielen PDF-Objekten ab", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    for (let index = 0; index <= MAX_BRIEFPAPIER_PDF_OBJEKTE; index++) {
      pdf.context.register(pdf.context.obj({ Value: index }));
    }
    const bytes = await pdf.save();
    expect(bytes.byteLength).toBeLessThanOrEqual(MAX_BRIEFPAPIER_PDF_BYTES);

    const result = await pruefeBriefpapierPdf(bytes);

    expect(result.geeignet).toBe(false);
    expect(result.gruende).toContain("Das PDF enthält zu viele Objekte, um es sicher zu prüfen.");
  });

  it("lehnt PDFs mit mehr als 50 Seiten vor der Inhaltsprüfung ab", async () => {
    const pdf = await PDFDocument.create();
    for (let index = 0; index <= MAX_BRIEFPAPIER_PDF_SEITEN; index++) pdf.addPage();

    const result = await pruefeBriefpapierPdf(await pdf.save());

    expect(result.geeignet).toBe(false);
    expect(result.gruende).toContain("Das PDF enthält zu viele Seiten, um es sicher zu prüfen (höchstens 50).");
  });
});
