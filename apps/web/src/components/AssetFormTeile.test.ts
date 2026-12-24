import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AssetFormValues } from "./AssetForm.tsx";
import { AssetDisposal, AssetPrivateUse } from "./AssetFormTeile.tsx";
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
  kost2Id: null,
  disposalDate: null,
  disposalWithdrawal: null,
  privateUse: { listPrice: 4_800_000, drive: "verbrenner", rate: 100, vat: true },
  note: "",
};

/** Felder der Privatnutzung bis zur ersten AfA-Buchung; danach steht sie als Liste (`AssetPrivateUseBooked`, AssetForm.test.ts) */
function zeichne(initial: AssetFormValues) {
  const v = assetState(initial);
  const { suggestion, effectiveRate, monthly, batteryOffered, batteryDeduction, firstRegistrationText } = readAsset(v, true, true);
  const battery = { offered: batteryOffered, deduction: batteryDeduction, firstRegistration: firstRegistrationText };
  return renderToStaticMarkup(createElement(AssetPrivateUse, { v, set: () => {}, suggestion, effectiveRate, monthly, battery, error: () => undefined }));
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

it("verknüpft den Umsatzsteuerhinweis auch bei Batterieabschlag genau einmal mit dem Kästchen", () => {
  const html = zeichne({
    ...wagen,
    acquisitionDate: "2018-03-15",
    privateUse: { drive: "elektro", rate: 100, listPrice: 4_500_000, vat: true, battery: { capacity: 25_400, firstRegistrationYear: 2018 } },
  });
  expect(html).toContain("Batteriekapazität");
  expect(html).toContain("für die Batterie");
  expect(kaestchen(html.slice(html.indexOf("Jahr der Erstzulassung")))).toEqual({
    name: "Umsatzsteuer auf die Privatnutzung",
    hinweis: "Ohne Vorsteuerabzug beim Kauf oder als Kleinunternehmer fällt keine Umsatzsteuer an.",
  });
  expect(html.match(/Ohne Vorsteuerabzug beim Kauf/g)).toHaveLength(1);
});

it("zeigt bei ausgeschalteter Umsatzsteuer keine einzelne Null vor dem Buchungshinweis", () => {
  const html = zeichne({ ...wagen, privateUse: { drive: "verbrenner", rate: 100, listPrice: 4_800_000, vat: false } });
  expect(html.replace(/<[^>]+>/g, "")).toContain("Entnahme. Gebucht wird");
});

describe("Abschnitt „Abgang“", () => {
  it("zeigt den Fehler am Abgangsdatum (#3804)", () => {
    const v = { ...assetState(wagen), disposalDate: "9999-05-01" };
    const { errors } = readAsset(v, true);
    const html = renderToStaticMarkup(
      createElement(AssetDisposal, { v, set: () => {}, locked: false, withdrawalAvailable: true, error: (key) => errors[key] ?? undefined }),
    );
    expect(html).toContain("Wähle einen Tag bis zum 31.12.2100.");
  });
});
