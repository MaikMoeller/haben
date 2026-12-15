import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { rateOptions } from "./AssetFormTeile.tsx";
import { LeasedVehicleForm } from "./LeasedVehicleForm.tsx";
import type { LeasedVehicleValues } from "./leased-vehicle-form-lesen.ts";

const wagen: LeasedVehicleValues = {
  name: "Leasingwagen",
  listPrice: 8_000_000,
  drive: "elektro",
  rate: 25,
  vat: true,
  leaseStart: "2025-07-15",
  openingDate: null,
  leaseEnd: null,
  note: "",
};

/** Text der Knöpfe mit role="combobox" im statischen HTML (Select, #3148) */
const comboboxes = (html: string) =>
  [...html.matchAll(/<button[^>]*role="combobox"[^>]*>(.*?)<\/button>/g)].map(([, inhalt]) => (inhalt ?? "").replace(/<[^>]+>/g, ""));

/** Inhalt des gesperrten fieldset um Listenpreis, Antrieb, Satz und Umsatzsteuer, leer ohne Sperre */
const gesperrt = (html: string) => /<fieldset class="stack fieldset-plain" disabled="">(.*?)<\/fieldset>/.exec(html)?.[1] ?? "";

const zeichne = (initial: LeasedVehicleValues | null, locked: boolean) =>
  renderToStaticMarkup(
    createElement(LeasedVehicleForm, { initial, locked, kleinunternehmer: false, submitLabel: "Speichern", busy: false, onSubmit: () => {} }),
  );

describe("Antrieb und Satz als Auswahl wie im Formular einer Anlage (#3085, #3148)", () => {
  it("zeigt den gespeicherten Antrieb und Satz, den Vorschlag in der Bezeichnung", () => {
    expect(comboboxes(zeichne(wagen, false))).toEqual(["Elektro", "0,25 % (Vorschlag)"]);
    expect(comboboxes(zeichne({ ...wagen, rate: 100 }, false))).toEqual(["Elektro", "1 %"]);
  });

  it("gesperrt, sobald ein Jahr gebucht ist", () => {
    expect(comboboxes(gesperrt(zeichne(wagen, true)))).toEqual(["Elektro", "0,25 % (Vorschlag)"]);
    expect(gesperrt(zeichne(wagen, false))).toBe("");
  });

  it("nennt beim Satz den Beginn des Leasings statt der Anschaffung (BMF 05.11.2021, Rdnr. 21)", () => {
    expect(rateOptions(25, "2025-07-15", true).map((o) => o.description)).toEqual([
      "Verbrenner, Hybride ohne Begünstigung und jedes Auto, dessen Leasing vor 2019 begann",
      "Leasing ab 2019: begünstigter Plug-in-Hybrid oder Elektroauto über 100.000 € Listenpreis",
      "Leasing ab 2019: Elektroauto bis 100.000 € Listenpreis",
    ]);
  });

  it("ohne Listenpreis oder Beginn steht kein Vorschlag in der Bezeichnung", () => {
    expect(rateOptions(null, "", true).map((o) => o.label)).toEqual(["1 %", "0,5 %", "0,25 %"]);
    expect(comboboxes(zeichne(null, false))).toEqual(["Elektro", "1 %"]);
  });
});
