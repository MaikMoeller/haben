import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KontenContext } from "../lib/use-konten.ts";
import { steuerVorgabeGruppen } from "./ContactSteuerVorgabe.tsx";
import { BehandlungsOptionen, SatzOption } from "./KontoNummerFelder.tsx";
import { treatmentGroups } from "./OutgoingTaxFields.tsx";

const konten = { kontenrahmen: "SKR04", rechtsform: "gmbh", wirtschaftsjahr: { beginnMonat: 1, gruendung: null } } as const;
const html = (kind: ReactNode, value: typeof konten | null = konten) => renderToStaticMarkup(createElement(KontenContext, { value }, kind));
const behandlungen = createElement(BehandlungsOptionen, { keys: ["regulaer", "reverse_charge"], assetDisposal: false });

describe("Auswahllisten mit Kontonummer (#4566)", () => {
  it("nennt das Konto je Steuerbehandlung der Fremdrechnung, ohne Konten nur den Namen", () => {
    expect(html(behandlungen)).toContain("(Reverse Charge) (4336)</option>");
    expect(html(behandlungen)).toContain("(19 %, 7 % oder 0 %)</option>");
    expect(html(behandlungen, null)).toContain("(Reverse Charge)</option>");
  });

  it("nennt am Steuersatz nur bei Erlösen das Konto; sonstige Erträge buchen bei jedem Satz auf dasselbe", () => {
    expect(html(createElement(SatzOption, { kategorie: "erloese", satz: 700, label: "7 %" }))).toBe('<option value="700">7 % (4300)</option>');
    expect(html(createElement(SatzOption, { kategorie: "erloese", satz: 0, label: "ohne" }))).toBe('<option value="0">ohne (4184)</option>');
    expect(html(createElement(SatzOption, { kategorie: "sonstigeErtraege", satz: 700, label: "7 %" }))).toBe('<option value="700">7 %</option>');
  });

  it("nennt in Rechnung und Kontakt das Konto offen und geschlossen, beim Verkauf einer Anlage das Verkaufskonto", () => {
    const finden = (gruppen: ReturnType<typeof treatmentGroups>, wert: string) => gruppen.flatMap((g) => g.options).find((o) => o.value === wert);
    const rechnung = finden(treatmentGroups(false, undefined, "SKR03"), "drittland");
    // Geschlossen steht die Nummer für sich, damit das Feld den Namen kürzt und nicht sie
    expect([rechnung?.label, rechnung?.closedLabel, rechnung?.closedEnd]).toEqual([
      expect.stringMatching(/ \(8338\)$/),
      expect.stringMatching(/Umsatzsteuer$/),
      "(8338)",
    ]);
    const gesperrt = finden(steuerVorgabeGruppen(true, "SKR04"), "reverse_charge");
    expect([gesperrt?.closedLabel, gesperrt?.closedEnd]).toEqual([expect.not.stringContaining("4336"), "(4336)"]);
    expect(finden(steuerVorgabeGruppen(false, "SKR04"), "reverse_charge")?.label).toMatch(/ \(4336\)$/);
    expect(finden(treatmentGroups(false, undefined, "SKR04", true), "ig_lieferung")?.label).not.toBe(
      finden(treatmentGroups(false, undefined, "SKR04"), "ig_lieferung")?.label,
    );
    expect(finden(treatmentGroups(false), "drittland")?.label).not.toMatch(/\(\d{4}\)$/);
  });
});
