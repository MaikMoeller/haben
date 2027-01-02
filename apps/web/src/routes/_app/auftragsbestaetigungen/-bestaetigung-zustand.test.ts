import { expect, it } from "vitest";
import { emptyLine, parseLine } from "../../../lib/editor-lines.ts";
import { referenzWerte } from "../../../lib/referenzen.ts";
import { directConfirmationSchema } from "../../../server/modules/rechnungen/order-confirmations.ts";
import { directInput } from "./-bestaetigung-zustand.ts";

it("schickt Positionen und Referenzen, wie das strenge Schema der direkten Bestätigung sie annimmt", () => {
  const position = { ...emptyLine("Std.", 1900), description: "Netzwerkschrank", unitPrice: "890,00" };
  const mitBild = { ...position, imageSha256: "a".repeat(64), hideImage: true };
  const fields = {
    contactId: "7f1b0c8e-0d5a-4b52-9a51-3f0b7a3d9c11",
    serviceFrom: "",
    serviceTo: "",
    priceMode: "netto",
    intro: "",
    note: "",
    parsed: [parseLine(position), parseLine(mitBild)],
  } as unknown as Parameters<typeof directInput>[0];

  const references = referenzWerte({ buyerOrderReference: "Abruf 17", contractReference: "RV-2026-7", projectReference: "Neubau Halle 3" });
  const { lines, ...rest } = directConfirmationSchema.parse(directInput(fields, references, "2026-10-05"));
  expect(rest).toMatchObject(references);
  expect(lines).toMatchObject([{ description: "Netzwerkschrank" }, { description: "Netzwerkschrank" }]);
});
