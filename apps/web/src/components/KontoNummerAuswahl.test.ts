import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { emptyLine } from "../lib/editor-lines.ts";
import { KontenContext } from "../lib/use-konten.ts";
import { BelegUmsatzsteuer } from "./BelegUmsatzsteuer.tsx";
import { LineZahlen } from "./InvoiceEditorLineRow.tsx";
import { useKindOptions } from "./KontoNummerFelder.tsx";
import type { SelectOption } from "./Select.tsx";

/* Was die Listen an ihr Auswahlfeld geben: das Konto, auf das gebucht wird, auch in den Sonderfällen (#4566) */

const gezeigt = vi.hoisted(() => ({ options: [] as SelectOption[] }));
vi.mock("./Select.tsx", () => ({
  Select: ({ options }: { options: SelectOption[] }) => {
    gezeigt.options = options;
    return null;
  },
}));

const konten = { kontenrahmen: "SKR04", rechtsform: "einzelunternehmen", wirtschaftsjahr: { beginnMonat: 1, gruendung: null } } as const;
const rendern = (kind: ReactNode) => renderToStaticMarkup(createElement(KontenContext, { value: konten }, kind));
const eintrag = (value: string) => gezeigt.options.find((o) => o.value === value);
const umsatzsteuer = (kleinunternehmer: boolean, ohneVorsteuerabzug: boolean) =>
  createElement(BelegUmsatzsteuer, { value: null, onChange: () => {}, looksLikeReverseCharge: false, kleinunternehmer, ohneVorsteuerabzug });

it("Beleg nach § 13b: Ohne Vorsteuerabzug steht kein Vorsteuerkonto da", () => {
  rendern(umsatzsteuer(false, false));
  expect(eintrag("eu")?.description).toContain("Umsatzsteuer 3837, Vorsteuer 1407");
  for (const [kleinunternehmer, ohneAbzug] of [
    [true, false],
    [false, true],
  ] as const) {
    rendern(umsatzsteuer(kleinunternehmer, ohneAbzug));
    expect(eintrag("eu")?.description).toContain("Umsatzsteuer 3837");
    expect(eintrag("eu")?.description).not.toContain("1407");
    expect(eintrag("eu")?.description).not.toContain("abziehbar");
  }
});

const labels: string[] = [];
function KindProbe({ method }: { method: "gwg" | "sammelposten" }) {
  labels.splice(0, labels.length, ...useKindOptions(method).map((o) => o.label));
  return null;
}

it.each([
  ["gwg", "0670"],
  ["sammelposten", "0675"],
] as const)("Art einer Anlage: %s nennt sein Konto, nicht das der Art", (method, konto) => {
  rendern(createElement(KindProbe, { method }));
  expect(labels.length).toBeGreaterThan(3);
  for (const label of labels) expect(label.endsWith(` (${konto})`)).toBe(true);
});

it.each([
  [false, "Konto 4400"],
  [true, "Konto 4845"],
] as const)("Steuersatz der Position, Verkauf aus dem Anlagevermögen %s: %s", (assetDisposal, erwartet) => {
  const props = {
    line: emptyLine("Stunde", 1900),
    nummer: "1",
    parsed: { valid: true, quantity: 1000, unitPrice: 100_00 },
    zelle: () => undefined,
    units: [],
    amountLabel: "Gesamt netto",
    currencyCode: "EUR",
    grossPrices: false,
    fixedRate: null,
    assetDisposal,
    mitRabatt: false,
    update: () => undefined,
  } as unknown as Parameters<typeof LineZahlen>[0];
  rendern(createElement(LineZahlen, props));
  expect(eintrag("1900")?.description).toBe(erwartet);
});
