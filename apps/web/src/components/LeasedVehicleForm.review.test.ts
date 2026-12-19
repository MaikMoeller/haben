import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LeasedVehicleForm } from "./LeasedVehicleForm.tsx";
import type { LeasedVehicleValues } from "./leased-vehicle-form-lesen.ts";

// Review #3139, Runde 3: Der Antrieb heißt seit #3132 nur noch „Plug-in-Hybrid“; die Bedingung für 0,5 % nennt im Formular
// einer Anlage der Hinweis am Satz (rateHint). Das Formular gemieteter und geleaster Fahrzeuge (#3143) nutzt dieselben
// Antriebe (DRIVE_OPTIONS) und schlägt für einen Hybrid ab 2019 ebenso 0,5 % vor (BMF vom 05.11.2021, Rdnr. 21).
const hybrid: LeasedVehicleValues = {
  name: "Leasing Plug-in-Hybrid",
  listPrice: 5_500_000,
  drive: "hybrid",
  rate: 50,
  vat: true,
  leaseStart: "2024-03-01",
  openingDate: null,
  leaseEnd: null,
  note: "",
};

const zeichne = (initial: LeasedVehicleValues, locked = false) =>
  renderToStaticMarkup(
    createElement(LeasedVehicleForm, { initial, locked, kleinunternehmer: false, submitLabel: "Speichern", busy: false, onSubmit: () => {} }),
  );

describe("Plug-in-Hybrid im Formular gemieteter und geleaster Fahrzeuge (Review #3139)", () => {
  it("nennt beim vorgeschlagenen 0,5 % die Bedingung (begünstigt: 50 g CO₂/km oder Reichweite) wie das Formular einer Anlage", () => {
    const html = zeichne(hybrid);
    // Die Liste der Sätze mit ihren Erklärungen ist geschlossen und steht nicht im HTML; gemeint ist das sichtbare Formular
    expect(html).toContain("0,5 % (Vorschlag)");
    expect(html).toMatch(/begünstigt|50\sg CO₂\/km/);
  });

  it("bindet den Hinweis an den Vorschlag, auch wenn für den Hybrid 1 % gespeichert ist", () => {
    const html = zeichne({ ...hybrid, rate: 100 });
    expect(html).toContain("50\u00a0g CO₂/km");
  });

  it("nennt nach der ersten Buchung die Bedingung, ohne zum Ändern des gesperrten Satzes aufzufordern", () => {
    const html = zeichne(hybrid, true);
    expect(html).toContain("50\u00a0g CO₂/km");
    expect(html).not.toMatch(/stell 1\s% ein/);
    expect(html).toContain("sonst gilt 1\u00a0%");
  });
});
