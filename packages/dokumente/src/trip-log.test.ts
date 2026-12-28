import { type TripLogEntry, type TripLogReport, tripLogSummary } from "@haben/core";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { lesbar } from "./test-pdf.ts";
import { buildTripLogPdf, tripLogPdfData } from "./trip-log.ts";

/* Fahrtenbuch als PDF (#1092). Alle Fahrten sind erfunden. */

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
const report = (entries: TripLogEntry[], more: Partial<TripLogReport> = {}): TripLogReport => ({
  firma: "Nordlicht Software",
  vehicle: { name: "Kombi", licensePlate: "XX-HB 123", assignment: "privat" },
  zeitraum,
  stand: "2027-01-04",
  entries,
  summary: tripLogSummary(
    entries.filter((e) => e.reversedOn === null),
    zeitraum,
    "einzelunternehmen",
  ),
  ...more,
});

const privat = { destination: "", purpose: "", partner: "" };
const mixed = [
  entry({ detour: "über Beispielheim" }),
  entry({ id: "b", kind: "privat", startDate: "2026-05-05", endDate: "2026-05-10", startKm: 10_100, endKm: 10_140, recordedOn: "2026-05-30", ...privat }),
  entry({ id: "c", startDate: "2026-05-11", endDate: "2026-05-11", startKm: 10_140, endKm: 10_900, reversedOn: "2026-05-12", recordedOn: "2026-05-11" }),
];

describe("Fahrtenbuch als PDF (#1092)", () => {
  it("Kopf: Fahrzeug, Kilometer je Art und betrieblicher Anteil", () => {
    expect(tripLogPdfData(report(mixed))).toMatchObject({
      title: "Fahrtenbuch 2026",
      vehicle: "Kombi, Kennzeichen XX-HB 123, privates Fahrzeug",
      covered: "Aufgezeichnet vom 04.05.2026 (10.000\u00a0km) bis 10.05.2026 (10.140\u00a0km).",
      figures: [
        { label: "Betriebliche Fahrten", value: "80\u00a0km" },
        { label: "Wege zur Betriebsstätte", value: "0\u00a0km" },
        { label: "Privatfahrten", value: "40\u00a0km" },
        { label: "Ohne Aufzeichnung", value: "20\u00a0km" },
        { label: "Gesamt", value: "140\u00a0km" },
        { label: "Betrieblicher Anteil", value: "57,14\u00a0%" },
      ],
    });
  });

  it("Zeilen: Umweg beim Ziel, Lücke an ihrer Stelle, Storno ohne Kilometer, später Eintrag benannt", () => {
    expect(tripLogPdfData(report(mixed)).rows).toEqual([
      ["04.05.2026", "Betriebliche Fahrt", ["Musterstadt", "Umweg: über Beispielheim"], "Workshop", "Kunde A", "10.000", "10.080", "80", "04.05.2026", ""],
      ["04.05.2026 bis 05.05.2026", "Ohne Aufzeichnung", [], "", "", "10.080", "10.100", "20", "", ""],
      ["05.05.2026 bis 10.05.2026", "Privatfahrt", [], "", "", "10.100", "10.140", "40", "30.05.2026", "spät erfasst"],
      ["11.05.2026", "Betriebliche Fahrt", ["Musterstadt"], "Workshop", "Kunde A", "10.140", "10.900", "", "11.05.2026", "storniert am 12.05.2026"],
    ]);
  });

  it("sagt, ob Wege zur Betriebsstätte zum betrieblichen Anteil zählen (§ 8 Abs. 2 Satz 4 EStG)", () => {
    const notes = (rechtsform: "gbr" | "gmbh") => tripLogPdfData(report(mixed, { summary: tripLogSummary(mixed, zeitraum, rechtsform) })).notes.join(" ");
    expect(notes("gbr")).toContain("die betrieblichen Fahrten und die Wege zur Betriebsstätte geteilt durch");
    expect(notes("gmbh")).toContain("Wege zur Betriebsstätte zählen nicht dazu");
  });

  it("nennt einen Zeitraum vorläufig, solange er nicht zu Ende ist", () => {
    expect(tripLogPdfData(report(mixed)).preliminary).toBeNull();
    expect(tripLogPdfData(report(mixed, { stand: "2026-12-31" })).preliminary).toContain("Stand 31.12.2026");
  });

  it("quer auf A4 mit Titel als Überschrift; viele Zeilen laufen auf weitere Seiten", async () => {
    const entries = Array.from({ length: 80 }, (_, i) => entry({ id: String(i), startKm: i * 10, endKm: i * 10 + 10 }));
    const pdf = buildTripLogPdf(report(entries));
    const doc = await PDFDocument.load(pdf);
    const { width, height } = doc.getPage(0).getSize();
    expect([Math.round(width), Math.round(height)]).toEqual([842, 595]);
    expect(doc.getPageCount()).toBeGreaterThan(1);
    expect(await lesbar(pdf)).toMatchObject({ h1: ["Fahrtenbuch 2026"], fenstertitel: true });
  });

  it("entsteht auch ohne Einträge und mit Emoji im Zweck", () => {
    expect(tripLogPdfData(report([]))).toMatchObject({ rows: [], covered: null, empty: "Keine Einträge im Zeitraum." });
    for (const entries of [[], [entry({ purpose: "Abholung 📦" })]]) expect(Buffer.from(buildTripLogPdf(report(entries)).slice(0, 5)).toString()).toBe("%PDF-");
  });
});
