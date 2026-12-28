import { describe, expect, it } from "vitest";
import { tripLogCsv } from "./trip-log-export.ts";
import { type TripLogEntry, tripLogSummary } from "./trip-log.ts";

/* CSV des Fahrtenbuchs (#1092). Alle Fahrten sind erfunden. */

const entry = (e: Partial<TripLogEntry>): TripLogEntry => ({
  id: "a",
  kind: "betrieblich",
  startDate: "2026-05-04",
  endDate: "2026-05-04",
  startKm: 10_000,
  endKm: 10_080,
  destination: "Musterstadt",
  detour: "",
  purpose: "Workshop",
  partner: "Kunde A",
  recordedOn: "2026-05-04",
  reversedOn: null,
  ...e,
});

const zeitraum = { von: "2026-01-01", bis: "2026-12-31" };
const lines = (entries: TripLogEntry[]) => {
  const valid = entries.filter((e) => e.reversedOn === null);
  const csv = tripLogCsv({
    firma: "Testfirma",
    vehicle: { name: "Kombi", licensePlate: "XX-HB 123", assignment: "privat" },
    zeitraum,
    stand: "2026-12-31",
    entries,
    summary: tripLogSummary(valid, zeitraum, "einzelunternehmen"),
  });
  return csv.replace(/^\uFEFF/, "").split("\r\n");
};

describe("tripLogCsv", () => {
  it("nennt je Eintrag alle Angaben, Erfassung und späten Eintrag", () => {
    expect(lines([entry({ detour: "über Beispielheim", recordedOn: "2026-05-20" })])).toEqual([
      "Beginn;Ende;Art;Ziel;Umweg;Zweck;Geschäftspartner;Kilometerstand Beginn;Kilometerstand Ende;Kilometer;Erfasst am;Spät erfasst;Storniert am;Eintrag-ID",
      "2026-05-04;2026-05-04;Betriebliche Fahrt;Musterstadt;über Beispielheim;Workshop;Kunde A;10000;10080;80;2026-05-20;ja;;a",
      "",
    ]);
  });

  it("lässt bei einer stornierten Fahrt die Kilometer weg, damit die Summe der Spalte stimmt", () => {
    const [, reversed, valid] = lines([entry({ id: "alt", endKm: 10_800, reversedOn: "2026-05-05" }), entry({ id: "neu" })].reverse());
    expect(reversed).toContain(";10000;10080;80;2026-05-04;nein;;neu");
    expect(valid).toContain(";10000;10800;;2026-05-04;nein;2026-05-05;alt");
  });

  it("schreibt eine Lücke als eigene Zeile", () => {
    expect(lines([entry({}), entry({ id: "b", startKm: 10_100, endKm: 10_200, startDate: "2026-05-09", endDate: "2026-05-09" })])[2]).toBe(
      "2026-05-04;2026-05-09;Ohne Aufzeichnung;;;;;10080;10100;20;;;;",
    );
  });
});
