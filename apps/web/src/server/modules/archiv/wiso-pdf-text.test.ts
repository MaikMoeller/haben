import { readWisoContactList, readWisoAssetRegister } from "@haben/import";
import { NodeCompiler } from "@myriaddreamin/typst-ts-node-compiler";
import { PdfError } from "@speicherstadt/pdf";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { UserError } from "../../errors.ts";
import { pdfLeser, schliessePdfLeser } from "../../pdf-leser.ts";
import { readWisoPdf } from "./wiso-pdf.ts";
import { wisoPageTexts } from "./wiso-pdf-text.ts";

vi.mock("../../env.ts", () => ({ env: () => ({}) }));
afterAll(schliessePdfLeser);
afterEach(() => {
  vi.restoreAllMocks();
});

it("erhält die Spaltenpositionen der WISO-Liste und meldet weitere Seiten", async () => {
  const info = vi.spyOn(pdfLeser().leser, "info");
  const pdf = NodeCompiler.create().pdf({
    mainFileContent: `#grid(columns: (60mm, 50mm), [Name, Anschrift], [Telefon], [0001, Muster], [0123456])
#pagebreak()
Zweite Seite`,
  });
  const result = await wisoPageTexts(pdf, 1);
  expect(result?.truncated).toBe(true);
  expect(info).not.toHaveBeenCalled();
  expect(result?.pages).toHaveLength(1);
  const [kopf, zeile] = result!.pages[0]!.split("\n");
  expect(kopf).toMatch(/Anschrift {2,}Telefon/);
  expect(zeile!.indexOf("0123456")).toBe(kopf!.indexOf("Telefon"));
});

it("richtet auch abgesetzte Kontakte an der Telefonspalte des gemeinsamen Tabellenkopfs aus", async () => {
  const pdf = NodeCompiler.create().pdf({
    mainFileContent: `#grid(columns: (60mm, 50mm), [Name, Anschrift], [Telefon], [0001, Musterunternehmen], [0123456])
#v(25mm)
#grid(columns: (60mm, 50mm), [0002, Klein], [0987654])`,
  });
  const result = await wisoPageTexts(pdf, 1);
  const [kopf, erste, zweite] = result!.pages[0]!.split("\n");
  expect(kopf).toContain("Telefon");
  expect(erste!.indexOf("0123456")).toBe(kopf!.indexOf("Telefon"));
  expect(zweite!.indexOf("0987654")).toBe(kopf!.indexOf("Telefon"));
});

it.each([
  [2, "0123456"],
  [4, "0123456"],
  [6, "0123456"],
  [6, "0 30 123456"],
] as const)("trennt bei %i pt Einzug im Kopf die Telefonnummer %s und den Umsatz vom Namen", async (einzug, telefon) => {
  const pdf = NodeCompiler.create().pdf({
    mainFileContent: `#set page(width: 350mm)
Kunden / Interessenten

#grid(columns: (70mm, 35mm, 45mm, 55mm, 30mm, 30mm),
[Name, Anschrift], [#h(${einzug}pt)Telefon], [Kontaktdaten], [Bankverbindung], [Umsatz], [Notizen],
[0001, Muster], [${telefon}], [], [], [], [],
[Musterweg 1], [], [], [], [120,00], [],
[10969 Berlin], [], [], [], [], [],
[2. Anschrift], [], [], [], [], [])`,
  });
  const result = await wisoPageTexts(pdf, 100);
  const { contacts, warnings } = readWisoContactList(result!.pages);
  expect(contacts).toMatchObject([{ number: "0001", name: "Muster", street: "Musterweg 1", postalCode: "10969", city: "Berlin" }]);
  expect(warnings).toEqual([expect.stringContaining("Zusatzangaben")]);
});

it.each([
  [5, "k.A.", 0],
  [24, "k.A.", 0],
  [24, "", 0],
  [24, "k.A.", 6],
] as const)("behält den Rechtsformzusatz bei %i pt Abstand und Telefon „%s“ mit %i pt Einzug im Kopf", async (abstand, telefon, einzug) => {
  const pdf = NodeCompiler.create().pdf({
    mainFileContent: `#set page(width: 350mm)
Kunden / Interessenten

#grid(columns: (70mm, 35mm, 45mm, 55mm, 30mm, 30mm),
[Name, Anschrift], [#h(${einzug}pt)Telefon], [Kontaktdaten], [Bankverbindung], [Umsatz], [Notizen])
#v(8mm)
#grid(columns: (70mm, 35mm, 45mm, 55mm, 30mm, 30mm),
[0001, Muster#h(${abstand}pt)GmbH], [${telefon}], [k.A.], [k.A.], [120,00], [k.A.],
[Musterweg 1], [], [], [], [], [],
[10969 Berlin], [], [], [], [], [],
[2. Anschrift], [], [], [], [], [])`,
  });
  const result = await wisoPageTexts(pdf, 100);
  const { contacts, warnings } = readWisoContactList(result!.pages);
  expect(contacts).toMatchObject([{ number: "0001", name: "Muster GmbH", street: "Musterweg 1", city: "Berlin" }]);
  expect(warnings).toEqual([]);
});

it("liest das Anlagenverzeichnis mit Kontogruppe und Summenzeile", async () => {
  const pdf = NodeCompiler.create().pdf({
    mainFileContent: `#set page(width: 350mm)
Verzeichnis der abnutzbaren Anlagegüter 2026

Nr Bezeichnung Anschaffungs- Anschaffungs- Zugänge / ND AfA RBW AfA RBW Anlagen-

datum kosten Teilabgänge Vorjahre Vorjahr 2026 31.12.2026 abgang

#h(8mm)410 Geschäftsausstattung

008 Kaffeemaschine 27.12.2016 588,19 3 588,19 0,00 0,00 0,00

Summen 588,19 588,19 0,00 0,00 0,00`,
  });
  const result = await wisoPageTexts(pdf, 100);
  expect(readWisoAssetRegister(result!.pages)).toMatchObject({ assets: [{ inventoryNumber: "008", cost: 58819 }], warnings: [] });
});

it("übergibt weder beschädigte PDFs noch gekürzte Seiten an den Import", async () => {
  expect(await wisoPageTexts(Buffer.from("%PDF-kaputt"), 100)).toBeNull();
  vi.spyOn(pdfLeser().leser, "pageText").mockResolvedValueOnce({ width: 100, height: 100, lines: [], truncated: true });
  expect(await wisoPageTexts(NodeCompiler.create().pdf({ mainFileContent: "Probe" }), 100)).toBeNull();
});

it.each([0, 4])("richtet abgesetzte Kontakte mit leeren Zellen an der um %i pt eingerückten Umsatzspalte aus", async (einzug) => {
  const pdf = NodeCompiler.create().pdf({
    mainFileContent: `#set page(width: 350mm)
Kunden / Interessenten

#grid(columns: (70mm, 35mm, 45mm, 55mm, 30mm, 30mm),
[Name, Anschrift], [Telefon], [Kontaktdaten], [Bankverbindung], [#h(${einzug}pt)Umsatz], [Notizen],
[0001, Muster], [k.A.], [k.A.], [k.A.], [120,00], [k.A.],
[Musterweg 1], [], [], [], [], [],
[10969 Berlin], [], [], [], [], [],
[2. Anschrift], [], [], [], [], [])
#v(8mm)
#grid(columns: (70mm, 35mm, 45mm, 55mm, 30mm, 30mm),
[0002, Klein], [], [], [], [134,00], [],
[Hafenweg 3], [], [], [], [], [],
[20457 Hamburg], [], [], [], [], [],
[2. Anschrift], [], [], [], [], [])`,
  });
  const result = await wisoPageTexts(pdf, 100);
  const { contacts, warnings } = readWisoContactList(result!.pages);
  expect(contacts.map(({ name }) => name)).toEqual(["Muster", "Klein"]);
  const zeilen = result!.pages[0]!.split("\n");
  const position = (wert: string) => zeilen.find((zeile) => zeile.includes(wert))!.indexOf(wert);
  expect(position("134,00")).toBe(position("Umsatz"));
  expect(warnings).toEqual([]);
});

it("bittet bei ausgelastetem PDF-Leser um einen neuen Versuch, statt die Datei als unlesbar abzulehnen", async () => {
  vi.spyOn(pdfLeser().leser, "pageCount").mockRejectedValueOnce(new PdfError("busy"));
  const pdf = NodeCompiler.create().pdf({ mainFileContent: "Kontakte" });
  const lesen = readWisoPdf(pdf, "Kein PDF", (pages) => pages);
  await expect(lesen).rejects.toBeInstanceOf(UserError);
  await expect(lesen).rejects.toThrow("Der PDF-Leser ist gerade ausgelastet. Bitte versuche es gleich noch einmal.");
});
