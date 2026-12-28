import { describe, expect, it, vi } from "vitest";
import { bestaetigung, type Erinnerung, erinnerungenFreigeben, erinnerungenText, wartendText } from "./erinnerungen.ts";

const erinnerung = (n: number) =>
  ({ id: `r${n}`, number: `2026-00${n}`, customer: `Kunde ${n}`, dueDate: "2026-10-01", open: n * 10_000, empfaenger: `k${n}@example.com` }) as Erinnerung;
const auswahl = [1, 2, 3, 4, 5, 6, 7].map(erinnerung);
const steuerung = { weiter: () => true, fortschritt: () => {} };
const gesendet = (id: string) => ({ id, nummer: id, fehler: null, versand: { status: "gesendet" as const } });

describe("Zahlungserinnerungen freigeben (#4064)", () => {
  it("nennt vor dem Senden, was hinausgeht: einzeln Rechnung, Kunde und Adresse, sonst Summe und Frist", () => {
    expect([erinnerungenText(1), erinnerungenText(3)]).toEqual(["Eine Zahlungserinnerung", "3 Zahlungserinnerungen"]);
    const angaben = (...eingabe: Parameters<typeof bestaetigung>) => bestaetigung(...eingabe).map((f) => [f.label, f.value.replaceAll("\u00a0", " ")]);
    expect(angaben(auswahl.slice(0, 1), 10)).toEqual([
      ["Rechnung", "2026-001"],
      ["Kunde", "Kunde 1"],
      ["Empfänger", "k1@example.com"],
      ["Zahlungsfrist", "10 Tage"],
      ["Offener Betrag", "100,00 €"],
    ]);
    expect(angaben(auswahl.slice(0, 2), 1)).toEqual([
      ["Zahlungsfrist", "1 Tag"],
      ["Offener Betrag", "300,00 €"],
    ]);
    // Erneut geht dieselbe Erinnerung hinaus, mit der Frist vom ersten Versuch
    expect(angaben(auswahl.slice(0, 2))).toEqual([["Offener Betrag", "300,00 €"]]);
  });

  it("sagt im Mahnwesen, was wartet, was nicht hinausging und was angehalten ist", () => {
    expect(wartendText({ bereit: 0, nichtGesendet: 0, angehalten: 0 })).toBeNull();
    expect(wartendText({ bereit: 1, nichtGesendet: 0, angehalten: 0 })).toBe("Zahlungserinnerungen: 1 wartet auf deine Freigabe.");
    expect(wartendText({ bereit: 2, nichtGesendet: 1, angehalten: 3 })).toBe(
      "Zahlungserinnerungen: 2 warten auf deine Freigabe, 1 nicht gesendet, 3 angehalten.",
    );
  });

  it("schickt in Paketen genau das, was die Seite gezeigt hat", async () => {
    const aufruf = vi.fn(async (teil: { id: string }[]) => teil.map((e) => gesendet(e.id)));
    expect(await erinnerungenFreigeben(auswahl, aufruf, steuerung)).toEqual({
      nichtFreigegeben: [],
      meldung: "7 Zahlungserinnerungen gesendet.",
      gelungen: true,
    });
    expect(aufruf.mock.calls.map(([teil]) => teil.length)).toEqual([5, 2]);
    expect(aufruf.mock.calls[0]![0][0]).toEqual({ id: "r1", open: 10_000, empfaenger: "k1@example.com" });
  });

  it("nennt, was nicht hinausging, mit seinem Grund", async () => {
    const aufruf = async () => [
      gesendet("r1"),
      { id: "r2", nummer: "2026-002", fehler: "Nicht mahnen bis 31.10.2026.", versand: null },
      { id: "r3", nummer: "2026-003", fehler: null, versand: { status: "fehlgeschlagen" as const, fehler: "Postfach voll" } },
    ];
    expect(await erinnerungenFreigeben(auswahl.slice(0, 3), aufruf, steuerung)).toEqual({
      nichtFreigegeben: [
        { id: "r2", kunde: "Kunde 2", zeile: "2026-002", grund: "Nicht mahnen bis 31.10.2026." },
        { id: "r3", kunde: "Kunde 3", zeile: "2026-003", grund: "Postfach voll" },
      ],
      meldung: "Eine Zahlungserinnerung gesendet. 2 nicht gesendet.",
      gelungen: false,
    });
  });

  it("sagt bei einem Abbruch, was bis dahin bestätigt ist", async () => {
    const aufruf = vi.fn(async (teil: { id: string }[]) => {
      if (aufruf.mock.calls.length > 1) throw new Error("Verbindung unterbrochen");
      return teil.map((e) => gesendet(e.id));
    });
    const ende = await erinnerungenFreigeben(auswahl, aufruf, steuerung);
    expect(ende.gelungen).toBe(false);
    expect(ende.meldung).toMatch(/^Abgebrochen: .*Bestätigt ist bis dahin: 5 Zahlungserinnerungen gesendet\./);
  });
});
