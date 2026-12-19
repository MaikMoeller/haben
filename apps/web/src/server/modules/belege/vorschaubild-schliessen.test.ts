import { createPdfReader } from "@speicherstadt/pdf";
import { expect, it, vi } from "vitest";
import { pdfLeser, schliessePdfLeser } from "../../pdf-leser.ts";
import { pdfDienst } from "./pdf-dienst.ts";
import { schliesseBelegseiten, vorschaubild } from "./belegseiten.ts";
import { textPdf } from "./test-text-pdf.ts";
import { ersteSeite } from "./vorschaubild.ts";

vi.mock("../../db/index.ts", () => ({ db: {}, schema: {} }));
vi.mock("../../env.ts", () => ({ env: () => ({}) }));
vi.mock("../../storage.ts", () => ({}));

it("nutzt auch nach einem Neustart denselben Leser wie Textebene und Briefpapier", () => {
  try {
    expect(pdfDienst().leser).toBe(pdfLeser().leser);
    schliessePdfLeser();
    expect(pdfDienst().leser).toBe(pdfLeser().leser);
  } finally {
    schliesseBelegseiten();
  }
});

it("bricht beim Schließen auch das dritte, noch wartende Listenbild ab", async () => {
  const lauf = Promise.allSettled(["a", "b", "c"].map((key) => vorschaubild(key, async () => textPdf(["Test"]))));
  schliesseBelegseiten();
  const status = (await lauf).map((ergebnis) => ergebnis.status);
  schliesseBelegseiten();
  expect(status).toEqual(["rejected", "rejected", "rejected"]);
});

it("bricht das laufende Vorschaubild schon beim Laden ab", async () => {
  const leser = createPdfReader();
  const ende = new AbortController();
  try {
    const load = () => {
      ende.abort();
      return textPdf(["Test"]);
    };
    await expect(ersteSeite(leser, { key: "a", load }, ende.signal)).rejects.toMatchObject({ code: "aborted" });
  } finally {
    leser.close();
  }
});

it("beginnt beim Schließen hinter einem Listenbild keinen wartenden Dateiabruf der Belegansicht", async () => {
  const bild = vorschaubild("a", async () => textPdf(["Liste"]));
  const laden = vi.fn(() => textPdf(["Belegansicht"]));
  const angaben = pdfDienst().leser.info({ key: "b", load: laden });
  const auftraege = Promise.allSettled([bild, angaben]);
  expect(laden).not.toHaveBeenCalled();
  schliesseBelegseiten();
  expect((await auftraege).map((auftrag) => auftrag.status)).toEqual(["rejected", "rejected"]);
  expect(laden).not.toHaveBeenCalled();
});
