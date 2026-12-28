import { describe, expect, it } from "vitest";
import type { OwnAccountChoice } from "../components/EigenesKontoWahl.tsx";
import { type Erloesart, erloeskontoEltern, mitPassendemErloeskonto } from "./erloeskonten.ts";

const REGULAER: Erloesart = { taxTreatment: "regulaer", taxDetails: null, variant: null, advanceType: null };
const KONTEN: OwnAccountChoice[] = [{ id: "workshops", account: "8410", name: "Workshops", parentCategory: "erloese19", archived: false }];

describe("Eigenes Erlöskonto im Rechnungseditor (#1281)", () => {
  it.each<[string, Partial<Erloesart>, number, string | null]>([
    ["19 %", {}, 1900, "erloese19"],
    ["7 %", {}, 700, "erloese7"],
    ["Kleinunternehmer", { taxTreatment: "kleinunternehmer" }, 0, "erloeseKleinunternehmer"],
    ["steuerfrei", { taxTreatment: "steuerfrei" }, 0, "erloeseSteuerfrei"],
    ["§ 13b", { taxTreatment: "reverse_charge" }, 0, null],
    ["Anzahlung", { variant: "abschlag", advanceType: "anzahlung" }, 1900, null],
    ["Teilleistung", { variant: "abschlag", advanceType: "teilleistung" }, 1900, "erloese19"],
    ["Verkauf einer Anlage", { taxDetails: { exemption: null, ancillary: null, foreignPlace: null, assetDisposal: true } }, 1900, null],
  ])("%s: Elternkonto", (_, art, satz, eltern) => {
    expect(erloeskontoEltern({ ...REGULAER, ...art }, satz)).toBe(eltern);
  });

  it("lässt ein Konto fallen, das nach einem Wechsel nicht mehr passt oder nicht zur Firma gehört", () => {
    const line = { taxRate: 1900, ownAccountId: "workshops" };
    expect(mitPassendemErloeskonto(line, KONTEN, REGULAER)).toBe(line);
    expect(mitPassendemErloeskonto({ ...line, taxRate: 700 }, KONTEN, REGULAER)).toEqual({ taxRate: 700, ownAccountId: null });
    expect(mitPassendemErloeskonto(line, [], REGULAER)).toEqual({ taxRate: 1900, ownAccountId: null });
    expect(mitPassendemErloeskonto({ taxRate: 700 }, KONTEN, REGULAER)).toEqual({ taxRate: 700 });
  });
});
