import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import {
  BRIEFPAPIER_PDF_MAX_MEMORY_BYTES,
  BRIEFPAPIER_PDF_TIMEOUT_MS,
  pruefeBriefpapierPdfBegrenzt,
  unterlegeBriefpapierBegrenzt,
} from "./briefpapier-pdf-prozess.ts";

describe("PDF-Prüfung im begrenzten Prozess", () => {
  it("verwendet die Limits des bestehenden PDF-Lesers", () => {
    expect(BRIEFPAPIER_PDF_TIMEOUT_MS).toBe(15_000);
    expect(BRIEFPAPIER_PDF_MAX_MEMORY_BYTES).toBe(512 * 1024 * 1024);
  });

  it("prüft eine beschädigte Datei im Worker und gibt keinen Prozessfehler nach außen", async () => {
    const result = await pruefeBriefpapierPdfBegrenzt(new TextEncoder().encode("%PDF-1.7 kaputt"));
    expect(result.geeignet).toBe(false);
    expect(result.gruende[0]).toMatch(/PDF-Prüfung wurde abgebrochen/);
  });

  it("bettet Briefpapier außerhalb des App-Prozesses ein", async () => {
    const briefpapier = new Uint8Array(await readFile(new URL("./test-fixtures/briefpapier-a4.pdf", import.meta.url)));

    const result = await unterlegeBriefpapierBegrenzt(briefpapier, briefpapier);

    expect(new TextDecoder().decode(result.subarray(0, 5))).toBe("%PDF-");
    expect(new TextDecoder().decode(result)).toContain("/Subtype /Form");
  });
});
