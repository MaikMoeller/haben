import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFString, degrees } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { briefpapierUnterlegen } from "./briefpapier-pdf.ts";

const geometriedaten = [
  { winkel: 0, matrix: [1, 0, 0, 1, -25, -40], link: [86, 67, 169.3333333333, 100.3333333333] },
  { winkel: 90, matrix: [0, -1, 1, 0, -40, 225], link: [51, 300.3333333333, 77.6666666667, 367] },
  { winkel: 180, matrix: [-1, 0, 0, -1, 225, 340], link: [252.6666666667, 433.6666666667, 336, 467] },
  { winkel: 270, matrix: [0, 1, -1, 0, 340, -25], link: [344.3333333333, 167, 371, 233.6666666667] },
] as const;

describe("Geometrie beim Einbetten von PDF-Briefpapier", () => {
  it.each(geometriedaten)("beschneidet auf die CropBox und richtet /Rotate $winkel korrekt aus", async ({ winkel, matrix, link: erwarteterLink }) => {
    const beleg = await PDFDocument.create();
    const belegSeite = beleg.addPage([400, 500]);
    belegSeite.setMediaBox(11, 17, 400, 500);
    belegSeite.node.addContentStream(beleg.context.register(beleg.context.stream(new TextEncoder().encode("% Beleginhalt"))));

    const briefpapier = await PDFDocument.create();
    const briefpapierSeite = briefpapier.addPage([300, 400]);
    briefpapierSeite.setCropBox(25, 40, 200, 300);
    briefpapierSeite.setRotation(degrees(winkel));
    briefpapierSeite.node.addContentStream(briefpapier.context.register(briefpapier.context.stream(new TextEncoder().encode("0 0 1 rg 25 40 200 300 re f"))));
    briefpapierSeite.node.addAnnot(
      briefpapier.context.register(
        briefpapier.context.obj({
          Type: "Annot",
          Subtype: "Link",
          Rect: [50, 70, 100, 90],
          Border: [0, 0, 0],
          F: 4,
          A: { S: "URI", URI: PDFString.of("https://example.org") },
        }),
      ),
    );

    const result = await briefpapierUnterlegen(await beleg.save(), await briefpapier.save());
    const pdf = await PDFDocument.load(result);
    const seite = pdf.getPage(0);
    const xobjects = seite.node.Resources()!.lookup(PDFName.of("XObject"), PDFDict);
    const form = xobjects
      .entries()
      .map(([, ref]) => pdf.context.lookup(ref))
      .find((object) => object instanceof PDFRawStream && object.dict.lookupMaybe(PDFName.of("Subtype"), PDFName)?.toString() === "/Form");
    expect(form).toBeInstanceOf(PDFRawStream);
    if (!(form instanceof PDFRawStream)) throw new Error("Das Briefpapier wurde nicht als Form-XObject eingebettet.");

    const bbox = form.dict
      .lookup(PDFName.of("BBox"), PDFArray)
      .asArray()
      .map((value) => pdf.context.lookup(value, PDFNumber).asNumber());
    expect(bbox).toEqual([25, 40, 225, 340]);
    const actualMatrix = form.dict
      .lookup(PDFName.of("Matrix"), PDFArray)
      .asArray()
      .map((value) => pdf.context.lookup(value, PDFNumber).asNumber());
    expect(actualMatrix).toEqual(matrix);

    const contents = seite.node.Contents();
    expect(contents).toBeInstanceOf(PDFArray);
    if (!(contents instanceof PDFArray)) throw new Error("Der Briefpapier-Stream fehlt auf der Zielseite.");
    const backgroundStream = contents.lookup(0, PDFRawStream);
    expect(new TextDecoder().decode(decodePDFRawStream(backgroundStream).decode())).toContain("q 11 17 400 500 re W n");

    const annotations = seite.node.Annots();
    expect(annotations?.size()).toBe(1);
    const annotation = pdf.context.lookup(annotations!.get(0)!, PDFDict);
    const actualLink = annotation
      .lookup(PDFName.of("Rect"), PDFArray)
      .asArray()
      .map((value) => pdf.context.lookup(value, PDFNumber).asNumber());
    actualLink.forEach((value, index) => {
      expect(value).toBeCloseTo(erwarteterLink[index]!, 5);
    });
  });
});
