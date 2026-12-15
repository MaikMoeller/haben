import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { LeasedVehicleForm } from "./LeasedVehicleForm.tsx";
import type { LeasedVehicleValues } from "./leased-vehicle-form-lesen.ts";
import type { SelectProps } from "./Select.tsx";

// Die geöffnete Liste gibt es im statischen HTML nicht: Select zeigt hier die Erklärungen seiner Einträge (Review #3143)
vi.mock("./Select.tsx", () => ({
  Select: (props: SelectProps) =>
    createElement("output", null, (props.options ?? []).map((o) => (typeof o.description === "string" ? o.description : "")).join(" | ")),
}));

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

const zeichne = (initial: LeasedVehicleValues) =>
  renderToStaticMarkup(
    createElement(LeasedVehicleForm, { initial, locked: false, kleinunternehmer: false, submitLabel: "Speichern", busy: false, onSubmit: () => {} }),
  );

describe("Satz je Monat im Formular des Fahrzeugs: Erklärung nach dem Beginn des Leasings (BMF 05.11.2021, Rdnr. 21)", () => {
  it("Leasing ab 15.07.2025: Wortlaut für Leasing und Preisgrenze 100.000 €", () => {
    const html = zeichne(wagen);
    expect(html).toContain("jedes Auto, dessen Leasing vor 2019 begann");
    expect(html).toContain("Leasing ab 2019: Elektroauto bis 100.000 € Listenpreis");
    expect(html).not.toContain("angeschafft");
  });

  it("Leasing ab 01.03.2024: Preisgrenze 70.000 €", () => {
    expect(zeichne({ ...wagen, leaseStart: "2024-03-01" })).toContain("Leasing ab 2019: Elektroauto bis 70.000 € Listenpreis");
  });
});
