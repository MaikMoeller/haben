import { describe, expect, it, vi } from "vitest";
import type { Tx } from "../../db/index.ts";
import { today } from "../../today.ts";
import { pruefeUmsatzgrenze, type UmsatzStand, UmsatzgrenzeError } from "./umsatzgrenze.ts";

/*
 * Den vereinnahmten Umsatz rechnet `auswertungen`, das über `rechnungen` steht (#1108). Wer festschreibt, übergibt die
 * Rechnung dafür; `rechnungen` hält keinen Zustand, der in einer zweiten Kopie des Moduls fehlen könnte.
 */

const tx = {} as Tx;
const rechnung = { kind: "rechnung" as const, issueDate: today(), taxTreatment: "kleinunternehmer" as const, taxDetails: null };
const ku = { foundedOn: null, kleinunternehmer: true };
const stand: UmsatzStand = async () => ({
  aktuell: { netto: 2_400_000 },
  vorjahr: { netto: 0 },
  jahresgrenze: 2_500_000,
  vorjahresgrenzeUeberschritten: false,
});

describe("Kleinunternehmergrenze beim Festschreiben", () => {
  it("fragt mit dem übergebenen Umsatz zurück", async () => {
    await expect(pruefeUmsatzgrenze(tx, rechnung, 50_000, ku, stand)).resolves.toBeUndefined();
    await expect(pruefeUmsatzgrenze(tx, rechnung, 200_000, ku, stand)).rejects.toThrow(UmsatzgrenzeError);
    const bestaetigt = { umsatz: 2_400_000, rechnung: 200_000, grenze: 2_500_000, vorjahresumsatz: undefined };
    await expect(pruefeUmsatzgrenze(tx, rechnung, 200_000, ku, stand, bestaetigt)).resolves.toBeUndefined();
  });

  it("fragt den Umsatz nicht ab, wo es keine Rückfrage gibt", async () => {
    const nieGefragt = vi.fn(stand);
    await expect(pruefeUmsatzgrenze(tx, { ...rechnung, taxTreatment: "regulaer" }, 200_000, ku, nieGefragt)).resolves.toBeUndefined();
    expect(nieGefragt).not.toHaveBeenCalled();
  });

  // § 19 Abs. 2 Satz 2 UStG: Der Verkauf eines Gegenstands des Anlagevermögens zählt nicht zum Gesamtumsatz (#3185);
  // die Summe des vereinnahmten Umsatzes lässt ihn aus demselben Grund weg
  describe("Verkauf aus dem Anlagevermögen", () => {
    const anlage = { ...rechnung, taxDetails: { exemption: null, ancillary: null, foreignPlace: null, assetDisposal: true } };

    it("fragt nicht zurück, auch wenn der Betrag die Grenze überschritte", async () => {
      await expect(pruefeUmsatzgrenze(tx, anlage, 200_000, ku, stand)).resolves.toBeUndefined();
    });

    it("fragt dieselbe Rechnung ohne das Kennzeichen weiter zurück", async () => {
      const ohne = { ...anlage, taxDetails: { ...anlage.taxDetails, assetDisposal: false } };
      await expect(pruefeUmsatzgrenze(tx, ohne, 200_000, ku, stand)).rejects.toThrow(UmsatzgrenzeError);
    });

    // Die Rückfrage zum Vorjahr hängt nicht an dieser Rechnung
    it("fragt weiter, wenn der Vorjahresumsatz über der Grenze lag", async () => {
      const vorjahrUeber: UmsatzStand = async () => ({
        aktuell: { netto: 2_400_000 },
        vorjahr: { netto: 2_600_000 },
        jahresgrenze: 2_500_000,
        vorjahresgrenzeUeberschritten: true,
      });
      const fehler = await pruefeUmsatzgrenze(tx, anlage, 200_000, ku, vorjahrUeber).catch((e: unknown) => e);
      expect(fehler).toBeInstanceOf(UmsatzgrenzeError);
      expect((fehler as UmsatzgrenzeError).vorjahresumsatz).toBe(2_600_000);
      expect((fehler as UmsatzgrenzeError).rechnung).toBe(0);
    });
  });

  // #2014: Heute regelbesteuert, rechnet eine Rechnung nach § 19 eine Leistung von vor dem Wechsel ab
  const vorjahr = `${Number(today().slice(0, 4)) - 1}-12-15`;
  const ausDemVorjahr = { ...rechnung, serviceFrom: vorjahr, serviceTo: vorjahr };
  const regel = { ...ku, kleinunternehmer: false };

  it("fragt nicht, wenn die Firma heute regelbesteuert ist und die Leistung im Vorjahr lag", async () => {
    const nieGefragt = vi.fn(stand);
    await expect(pruefeUmsatzgrenze(tx, ausDemVorjahr, 200_000, regel, nieGefragt)).resolves.toBeUndefined();
    expect(nieGefragt).not.toHaveBeenCalled();
  });

  // Eine Leistung aus dem Jahr des Wechsels lehnt schon die Prüfung der Behandlung ab (kleinunternehmerFuerLeistungstag,
  // Entscheidung in #2851; Postgres-Test „Wechsel mitten im Jahr“); bis hierher kommt nur eine aus einem Vorjahr
  it("fragt nicht, wenn die Firma heute regelbesteuert ist, auch ohne Leistungsangabe", async () => {
    const nieGefragt = vi.fn(stand);
    await expect(pruefeUmsatzgrenze(tx, rechnung, 200_000, regel, nieGefragt)).resolves.toBeUndefined();
    expect(nieGefragt).not.toHaveBeenCalled();
  });

  // Wer heute noch Kleinunternehmer ist, wird auch für eine Leistung aus dem Vorjahr gefragt: Das Entgelt fließt im
  // laufenden Jahr zu und zählt zu dessen Gesamtumsatz (Abschn. 19.1 Abs. 2, 19.3 UStAE); die Rückfrage entfällt nur bei
  // heute regelbesteuerter Firma (#2014, Vorgabe im Issue)
  it("fragt weiter, wenn die Firma heute Kleinunternehmer ist und die Leistung im Vorjahr lag", async () => {
    await expect(pruefeUmsatzgrenze(tx, ausDemVorjahr, 200_000, ku, stand)).rejects.toThrow(UmsatzgrenzeError);
  });

  // Im Build bündelt Nitro Plugins und Server Functions getrennt, jedes mit einer eigenen Kopie dieses Moduls; ein beim
  // Start belegter Zustand fehlte deshalb beim Festschreiben aus der Oberfläche (E2E fremdrechnung-kleinunternehmer)
  it("rechnet in jeder Kopie des Moduls gleich", async () => {
    vi.resetModules();
    const kopie = await import("./umsatzgrenze.ts");
    await expect(kopie.pruefeUmsatzgrenze(tx, rechnung, 200_000, ku, stand)).rejects.toThrow(kopie.UmsatzgrenzeError);
  });
});
