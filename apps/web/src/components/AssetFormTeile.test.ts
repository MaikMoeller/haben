import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AssetFormValues } from "./AssetForm.tsx";
import { AssetPrivateUse } from "./AssetFormTeile.tsx";
import { assetState, readAsset } from "./asset-form-lesen.ts";

const wagen: AssetFormValues = {
  name: "Prüfwagen",
  kind: "kfz",
  method: "linear",
  acquisitionDate: "2024-03-15",
  cost: 3_600_000,
  usefulLifeMonths: 72,
  degressiveRate: null,
  linearFromYear: null,
  memoValue: false,
  openingDate: "2024-03-15",
  openingBookValue: 3_600_000,
  kost1Id: null,
  disposalDate: null,
  disposalWithdrawal: null,
  privateUse: { listPrice: 4_800_000, drive: "verbrenner", rate: 100, vat: true },
  note: "",
};

/** Felder der Privatnutzung bis zur ersten AfA-Buchung; danach steht sie als Liste (`AssetPrivateUseBooked`, AssetForm.test.ts) */
function zeichne(initial: AssetFormValues) {
  const v = assetState(initial);
  const { suggestion, effectiveRate, monthly } = readAsset(v, true, true);
  return renderToStaticMarkup(createElement(AssetPrivateUse, { v, set: () => {}, suggestion, effectiveRate, monthly, error: () => undefined }));
}

/** Text des Labels um das erste Kästchen und der Hinweis, auf den es per aria-describedby zeigt */
function kaestchen(html: string) {
  const [, input, name] = html.match(/<label class="checkbox">(<input [^>]*\/>)([^<]*)<\/label>/) ?? [];
  const id = input?.match(/aria-describedby="([^"]+)"/)?.[1];
  const hinweis = id ? html.match(new RegExp(`<span id="${id}" class="field-hint">([^<]*)</span>`))?.[1] : undefined;
  return { name, hinweis };
}

describe("Kästchen „Auch privat genutzt“: Der Hinweis zur Listenpreismethode steht darunter, nicht im Namen (#3162)", () => {
  it("vor der ersten Buchung: Name nur „Auch privat genutzt“, der Hinweis hängt per aria-describedby daran", () => {
    expect(kaestchen(zeichne(wagen))).toEqual({
      name: "Auch privat genutzt",
      hinweis: "Jeden Monat zählt ein Teil des Bruttolistenpreises als Entnahme (Listenpreismethode, ohne Fahrtenbuch).",
    });
  });
});
