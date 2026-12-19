import { PDFDocument, PDFHexString, PDFName, PDFString, type PDFObject } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { hatUnsichereBriefpapierAktion } from "./briefpapier-pdf-aktionen.ts";

type PdfLiteral = string | number | boolean | null | PDFObject | PdfLiteral[] | { [key: string]: PdfLiteral };

async function pdfMitLink(aktion: { [key: string]: PdfLiteral }): Promise<PDFDocument> {
  const pdf = await PDFDocument.create();
  const seite = pdf.addPage();
  const annotation = pdf.context.obj({
    Type: "Annot",
    Subtype: "Link",
    Rect: [0, 0, 20, 20],
    F: 4,
    A: aktion,
  });
  seite.node.addAnnot(pdf.context.register(annotation));
  return pdf;
}

describe("PDF-Briefpapier-Aktionen", () => {
  it.each(["https://example.org", "mailto:info@example.org"])("erlaubt druckbare URI-Aktion %s", async (uri) => {
    const pdf = await pdfMitLink({ S: "URI", URI: PDFString.of(uri) });

    expect(hatUnsichereBriefpapierAktion(pdf)).toBe(false);
  });

  it("erlaubt eine hexadezimal gespeicherte druckbare URI-Aktion", async () => {
    const pdf = await pdfMitLink({ S: "URI", URI: PDFHexString.fromText("https://example.org") });

    expect(hatUnsichereBriefpapierAktion(pdf)).toBe(false);
  });

  it.each(["Launch", "GoToR", "GoToE", "SubmitForm", "ImportData"])("lehnt die Aktion /%s ab", async (typ) => {
    const pdf = await pdfMitLink({ S: typ });

    expect(hatUnsichereBriefpapierAktion(pdf)).toBe(true);
  });

  it("lehnt unbekannte Aktionsnamen auch ohne /Type /Action ab", async () => {
    const pdf = await pdfMitLink({ S: "PrivateAction", URI: PDFString.of("https://example.org") });

    expect(hatUnsichereBriefpapierAktion(pdf)).toBe(true);
  });

  it("lehnt Zusatzschlüssel in einer ansonsten gültigen URI-Aktion ab", async () => {
    const pdf = await pdfMitLink({ S: "URI", URI: PDFString.of("https://example.org"), IsMap: true });

    expect(hatUnsichereBriefpapierAktion(pdf)).toBe(true);
  });

  it("lehnt eine /Next-Kette auch hinter einem gültigen URI-Link ab", async () => {
    const pdf = await pdfMitLink({
      S: "URI",
      URI: PDFString.of("https://example.org"),
      Next: { S: "Launch", F: PDFString.of("/bin/sh") },
    });

    expect(hatUnsichereBriefpapierAktion(pdf)).toBe(true);
  });

  it.each(["EF", "AF", "XFA", "RichMedia", "EmbeddedFiles"])("lehnt aktive oder eingebettete Struktur /%s ab", async (schluessel) => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    pdf.catalog.set(PDFName.of(schluessel), pdf.context.obj({}));

    expect(hatUnsichereBriefpapierAktion(pdf)).toBe(true);
  });

  it("lehnt nicht erlaubte URI-Schemata ab", async () => {
    const pdf = await pdfMitLink({ S: "URI", URI: PDFString.of("javascript:alert(1)") });

    expect(hatUnsichereBriefpapierAktion(pdf)).toBe(true);
  });

  it("behandelt die Katalog-Basis-URI als Dokumentstruktur, nicht als URI-Aktion", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    pdf.catalog.set(PDFName.of("URI"), pdf.context.obj({ Base: PDFString.of("https://example.org") }));

    expect(hatUnsichereBriefpapierAktion(pdf)).toBe(false);
  });
});
