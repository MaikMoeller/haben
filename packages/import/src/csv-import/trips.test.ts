import { TRIP_KIND_LABEL, tripLogCsv, tripLogSummary, type TripLogEntry } from "@haben/core";
import { describe, expect, it } from "vitest";
import { suggestMapping } from "./mapping.ts";
import { planRows } from "./plan.ts";
import { readCsvTable } from "./read.ts";
import { TRIP_FIELDS, tripCandidates } from "./trips.ts";

/* Fahrten aus CSV (#4635). Alle Fahrten, Kennzeichen und Orte sind erfunden. */

/** Kopfzeile, wie eine Fahrtenbuch-App sie schreibt: mit Uhrzeiten, Summen und Spalten, die Haben nicht übernimmt */
const APP_HEADER =
  "Kennzeichen;Start;Startuhrzeit;Ende;Enduhrzeit;km von;km bis;Dauer (min);Distanz (km);Start-Adresse;End-Adresse;Fahrtart;Partner;Zweck;Notizen;Fahrer";

const candidates = (text: string) => {
  const read = readCsvTable(new TextEncoder().encode(text), { encoding: "auto", delimiter: ";" });
  if (!read.ok) throw new Error(read.error);
  return tripCandidates(read.table, suggestMapping(read.table.header, TRIP_FIELDS));
};

/** Eine Zeile mit den üblichen Werten; geändert wird nur, worum es geht */
const SIMPLE = {
  Kennzeichen: "XX-HB 123",
  Beginn: "05.01.2027",
  Ende: "",
  "km von": "48200",
  "km bis": "48254",
  Art: "Geschäftlich",
  Ziel: "Köln",
  Zweck: "Termin",
};
const row = (values: Partial<typeof SIMPLE> & Record<string, string>) => {
  const all: Record<string, string> = { ...SIMPLE, ...values };
  return candidates(`${Object.keys(all).join(";")}\n${Object.values(all).join(";")}`)[0]!;
};

describe("Spalten einer App", () => {
  const rows = candidates(
    [
      APP_HEADER,
      "XX-HB 123;05.01.27;08:10;05.01.27;09:02;48200;48254;52;54;Musterweg 1, Bonn;Domplatz 2, Köln;Geschäftlich;Muster GmbH;Angebot  besprechen;;Max",
      "XX-HB 123;05.01.27;23:40;06.01.27;00:20;48254;48290;40;36;Domplatz 2, Köln;Musterweg 1, Bonn;Privat;;;;Max",
    ].join("\r\n"),
  );

  it("erkennt Kennzeichen, Tage mit zweistelligem Jahr, Kilometerstände, Art, Ziel, Partner und Zweck", () => {
    expect(rows[0]).toEqual({
      line: 2,
      title: "XX-HB 123 · 05.01.27 · 48.200\u00a0km bis 48.254\u00a0km · Geschäftlich",
      errors: [],
      keys: [],
      value: {
        licensePlate: "XX-HB 123",
        kind: "betrieblich",
        startDate: "2027-01-05",
        endDate: "2027-01-05",
        startKm: 48_200,
        endKm: 48_254,
        destination: "Domplatz 2, Köln",
        detour: "",
        purpose: "Angebot besprechen",
        partner: "Muster GmbH",
      },
    });
  });

  it("übernimmt zur Privatfahrt nur Tage und Kilometer, auch über Mitternacht", () => {
    expect(rows[1]!.value).toMatchObject({ kind: "privat", startDate: "2027-01-05", endDate: "2027-01-06", destination: "", purpose: "", partner: "" });
    expect(JSON.stringify(rows[1])).not.toContain("Musterweg");
  });
});

describe("Werte", () => {
  it.each([
    ["Geschäftlich", "betrieblich"],
    ["betrieblich", "betrieblich"],
    ["Betriebliche Fahrt", "betrieblich"],
    ["Arbeitsweg", "betriebsstaette"],
    ["Weg zur Betriebsstätte", "betriebsstaette"],
    ["PRIVAT", "privat"],
    ["Privatfahrt", "privat"],
  ])("liest die Art „%s“ als %s", (Art, kind) => {
    expect(row({ Art }).value?.kind).toBe(kind);
  });

  it("rät bei einer unbekannten Art nicht", () => {
    expect(row({ Art: "nicht betrieblich" }).errors).toEqual([expect.stringMatching(/^Art: „nicht betrieblich“; möglich sind Geschäftlich/)]);
    expect(row({ Art: "" }).errors).toEqual(["Art fehlt"]);
  });

  it("nimmt das Ziel zum Weg zur Betriebsstätte, den Zweck nicht", () => {
    expect(row({ Art: "Arbeitsweg", Ziel: "Büro" }).value).toMatchObject({ destination: "Büro", purpose: "" });
    expect(row({ Art: "Arbeitsweg", Ziel: "", Zweck: "" }).errors).toEqual([]);
  });

  it("liest Kilometer mit Tausenderpunkt und Einheit, aber keine Nachkommastellen", () => {
    expect(row({ "km von": "48.200 km", "km bis": "1.248.254" }).value).toMatchObject({ startKm: 48_200, endKm: 1_248_254 });
    for (const wrong of ["48200,5", "48.25", "-5", "10000000", "abc"]) {
      expect(row({ "km von": wrong }).errors, wrong).toEqual([`Kilometerstand zu Beginn: „${wrong}“ ist kein Kilometerstand in ganzen Kilometern wie 48.254`]);
    }
  });

  it("nennt jedes fehlende oder falsche Feld einer Zeile", () => {
    expect(row({ Ziel: "", Zweck: "" }).errors).toEqual(["Ziel fehlt", "Zweck fehlt"]);
    expect(row({ Beginn: "", "km bis": "" }).errors).toEqual(["Beginn fehlt", "Kilometerstand am Ende fehlt"]);
    expect(row({ Ende: "31.02.27" }).errors).toEqual(["Ende: den 31.02.2027 gibt es nicht"]);
    expect(row({ Beginn: "5.1.2027", Ende: "morgen" }).errors).toEqual(["Ende: „morgen“ ist kein Datum wie 31.12.2025"]);
  });

  it("lehnt Formeln nur in Feldern ab, die Haben speichert", () => {
    expect(row({ Ziel: "=1+1" }).errors).toEqual([expect.stringContaining("Ziel: beginnt mit „=“")]);
    expect(row({ Art: "Privat", Ziel: "=1+1" }).errors).toEqual([]);
  });

  it("nimmt einen Kilometerstand ohne Ende", () => {
    expect(row({ Art: "Kilometerstand", "km bis": "" }).value).toMatchObject({ kind: "stand", startKm: 48_200, endKm: 48_200, destination: "" });
    expect(row({ Art: "Kilometerstand" }).errors).toEqual([expect.stringContaining("nur einen Tag und einen Stand")]);
    expect(row({ Art: "Kilometerstand", Ende: "06.01.2027", "km bis": "48200" }).errors).toEqual([expect.stringContaining("nur einen Tag und einen Stand")]);
  });
});

it("liest einen Kilometerstand mit sehr viel Leerraum ohne Wartezeit (Bun antwortet solange niemandem)", () => {
  const start = performance.now();
  expect(row({ "km bis": `4${" ".repeat(100_000)}8254` }).errors).toEqual([expect.stringContaining("ist kein Kilometerstand")]);
  expect(row({ "km bis": `48254${" ".repeat(100_000)}km` }).value).toMatchObject({ endKm: 48_254 });
  expect(performance.now() - start).toBeLessThan(500);
});

describe("Zeilen ohne Eintrag", () => {
  it("überspringt 0 km mit Grund, auch wenn der Zweck fehlt, nicht aber einen Kilometerstand", () => {
    const none = { "km bis": "48200", Zweck: "" };
    expect(row(none)).toMatchObject({ value: null, errors: [], skip: "0 km: Am Kilometerstand ändert sich nichts" });
    expect(row({ ...none, Art: "Kilometerstand" }).skip).toBeUndefined();
    expect(planRows([row(none)], [])).toEqual([
      expect.objectContaining({ status: "uebersprungen", value: null, message: "0 km: Am Kilometerstand ändert sich nichts" }),
    ]);
  });

  it("meldet verschobene Werte als Fehler, statt die Zeile still zu überspringen", () => {
    const [shifted] = candidates("Beginn;km von;km bis;Art;Storniert am\n05.01.2027;100;120;Privat;;Köln; Bonn");
    expect(shifted).toMatchObject({ value: null, errors: [expect.stringContaining("die Kopfzeile 5 Spalten")] });
    expect(shifted!.skip).toBeUndefined();
  });
});

describe("der eigene Export", () => {
  const base = { detour: "", partner: "", recordedOn: "2027-01-10", reversedOn: null };
  const none = { ...base, destination: "", purpose: "" };
  const entries: TripLogEntry[] = [
    { ...none, id: "1", kind: "stand", startDate: "2027-01-01", endDate: "2027-01-01", startKm: 100, endKm: 100 },
    {
      ...base,
      id: "2",
      kind: "betrieblich",
      startDate: "2027-01-05",
      endDate: "2027-01-06",
      startKm: 100,
      endKm: 180,
      destination: "Köln; Messe",
      purpose: "Termin",
      // Der Export setzt davor einen Apostroph, damit Excel keine Formel liest
      partner: "+Partner GmbH",
    },
    { ...none, id: "3", kind: "privat", startDate: "2027-01-06", endDate: "2027-01-06", startKm: 180, endKm: 190, reversedOn: "2027-01-08" },
    { ...none, id: "4", kind: "betriebsstaette", startDate: "2027-01-07", endDate: "2027-01-07", startKm: 200, endKm: 212, destination: "Büro" },
  ];
  const zeitraum = { von: "2027-01-01", bis: "2027-12-31" };
  const summary = tripLogSummary(
    entries.filter((entry) => !entry.reversedOn),
    zeitraum,
    "einzelunternehmen",
  );
  const vehicle = { name: "Kombi", licensePlate: "XX-HB 123", assignment: "betrieblich" } as const;
  const rows = candidates(tripLogCsv({ firma: "Mustermann IT", vehicle, zeitraum, stand: "2027-01-10", entries, summary }));

  it("kommt ohne Zuordnung von Hand wieder herein, ohne stornierte Einträge und Lücken", () => {
    expect(rows.flatMap((r) => r.errors)).toEqual([]);
    const taken = entries.filter((entry) => !entry.reversedOn).map(({ id: _id, recordedOn: _recordedOn, reversedOn: _reversedOn, ...trip }) => trip);
    expect(rows.flatMap((r) => r.value ?? [])).toEqual(taken.map((trip) => ({ licensePlate: "", ...trip })));
    expect(rows.flatMap((r) => r.skip ?? [])).toEqual(["Im Export storniert", "Lücke aus dem Export, keine Fahrt"]);
  });

  it("versteht jede Bezeichnung, die Haben für eine Art schreibt", () => {
    for (const Art of Object.values(TRIP_KIND_LABEL)) expect(row({ Art, "km bis": Art === TRIP_KIND_LABEL.stand ? "" : "48254" }).errors, Art).toEqual([]);
  });
});
