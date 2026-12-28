import { expect, it } from "vitest";
import { emptyLine, parseLine } from "../../../lib/editor-lines.ts";
import { directConfirmationSchema } from "../../../server/modules/rechnungen/order-confirmations.ts";
import { directInput } from "./-bestaetigung-zustand.ts";

it("schickt Positionen, wie das strenge Schema der direkten Bestätigung sie annimmt", () => {
  const position = { ...emptyLine("Std.", 1900), description: "Netzwerkschrank", unitPrice: "890,00" };
  const mitBild = { ...position, imageSha256: "a".repeat(64), hideImage: true };
  const fields = {
    contactId: "7f1b0c8e-0d5a-4b52-9a51-3f0b7a3d9c11",
    serviceFrom: "",
    serviceTo: "",
    orderNumber: "",
    priceMode: "netto",
    intro: "",
    note: "",
    parsed: [parseLine(position), parseLine(mitBild)],
  } as unknown as Parameters<typeof directInput>[0];

  const { lines } = directConfirmationSchema.parse(directInput(fields, "2026-10-05"));
  expect(lines).toMatchObject([{ description: "Netzwerkschrank" }, { description: "Netzwerkschrank" }]);
});
