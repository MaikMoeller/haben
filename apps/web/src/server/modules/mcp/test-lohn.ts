import type postgres from "postgres";
import { expect } from "vitest";
import type { EmployeeInput } from "../lohn/index.ts";

/*
 * Mitarbeiter für die Tests der Werkzeuge lohn und sv_meldungen (#1517), mit allen Angaben, die in keiner Antwort stehen
 * dürfen, und die Prüfung darauf. Alle Daten sind erfunden.
 */

export const GGF: EmployeeInput = {
  vorname: "Erika",
  nachname: "Muster",
  strasse: "Lindenweg 17",
  plz: "93047",
  ort: "Regensburg",
  geburtsdatum: "1980-04-12",
  steuerId: "86095742719",
  steuerklasse: 3,
  kinderfreibetraege: 1500,
  konfession: "ev",
  art: "ggf",
  monatsgehalt: 6123_45,
  krankenversicherung: "gesetzlich",
  krankenkasse: "Techniker Krankenkasse",
  krankenkasseBetriebsnummer: "15027365",
  zusatzbeitrag: 290,
  kinderUnter25: 3,
  svNummer: "12120480M123",
  statusfeststellung: "versicherungsfrei",
  eintritt: "2024-01-01",
  iban: "DE89370400440532013000",
};

export const ZWEITER_GGF: EmployeeInput = {
  ...GGF,
  vorname: "Max",
  nachname: "Beispiel",
  strasse: "Ahornallee 23",
  geburtsdatum: "1975-08-30",
  steuerId: "47291830467",
  steuerklasse: 1,
  konfession: "rk",
  monatsgehalt: 4321_09,
  svNummer: "12300875B456",
  iban: "DE02120300000000202051",
};

export const MINIJOB: EmployeeInput = {
  ...GGF,
  vorname: "Mia",
  nachname: "Aushilfe",
  strasse: "Birkenstieg 9",
  geburtsdatum: "2001-02-03",
  steuerId: "57549285017",
  konfession: null,
  art: "minijob",
  monatsgehalt: 543_21,
  personengruppe: "109",
  beitragsgruppen: "6100",
  taetigkeitsschluessel: "431143111",
  svNummer: "12030201A789",
  statusfeststellung: "",
  kinderfreibetraege: 0,
  kinderUnter25: 0,
  u1Satz: 80,
  u2Satz: 22,
  eintritt: "2026-10-01",
  iban: "DE12500105170648489890",
};

/** Alle Werte einer Antwort mit ihrem Schlüssel, auch verschachtelte */
export function werte(antwort: unknown, key = ""): [string, unknown][] {
  if (Array.isArray(antwort)) return antwort.flatMap((a) => werte(a, key));
  if (antwort && typeof antwort === "object") return Object.entries(antwort).flatMap(([k, v]) => werte(v, k));
  return [[key, antwort]];
}

const SPALTEN = [
  "strasse",
  "ort",
  "plz",
  "geburtsdatum",
  "steuer_id",
  "sv_nummer",
  "iban",
  "krankenkasse",
  "krankenkasse_betriebsnummer",
  "taetigkeitsschluessel",
];
const BETRAEGE = [
  "brutto",
  "steuer_brutto",
  "sv_brutto",
  "lohnsteuer",
  "soli",
  "kirchensteuer",
  "sv_arbeitnehmer",
  "sv_arbeitgeber",
  "pauschsteuer",
  "netto",
  "auszahlung",
];
const WOERTER =
  /steuer-?id|steuerklasse|versicherungsnummer|geburt|anschrift|stra(ß|ss)e|iban|brutto|netto|auszahlung|gehalt|entgelt|krankenkasse|konfession|kirche|evangelisch|katholisch|familienstand|kinder|elternzeit/i;

/**
 * Keine Angabe zu einer Person außer dem Namen: die gespeicherten Stammdaten, die Beträge jeder Abrechnung (als Zahl, in
 * Cent und als Text) und die Wörter dafür. Zahlen stehen nur unter `zahlen`, jede andere fällt auf.
 */
export async function nurErlaubtes(sql: postgres.Sql, text: string, zahlen: readonly string[], weitere: readonly string[] = []) {
  const antwort = werte(JSON.parse(text));
  expect(antwort.filter(([k, v]) => typeof v === "number" && !zahlen.includes(k))).toEqual([]);
  expect(text.replaceAll(/"link":"[^"]*"/g, "")).not.toMatch(WOERTER);
  for (const wert of weitere) expect(text).not.toContain(wert);

  const mitarbeiter = await sql`select *, geburtsdatum::text as geburtsdatum from employees`;
  expect(mitarbeiter.length).toBeGreaterThan(0);
  for (const m of mitarbeiter) {
    for (const spalte of SPALTEN) if (m[spalte]) expect(text, `${m.nachname} ${spalte}`).not.toContain(m[spalte]);
    expect(text).not.toContain((m.geburtsdatum as string).split("-").reverse().join("."));
  }
  const betraege = (await sql`select * from payslips`).flatMap((p) => BETRAEGE.map((b) => Number(p[b])));
  const alle = [...betraege, ...mitarbeiter.map((m) => Number(m.monatsgehalt))].filter((b) => b !== 0);
  const ausgegeben = new Set(antwort.map(([, v]) => v));
  for (const cent of alle) {
    expect(ausgegeben.has(cent / 100), `Betrag ${cent}`).toBe(false);
    expect(ausgegeben.has(cent), `Betrag ${cent}`).toBe(false);
    expect(text).not.toContain((cent / 100).toFixed(2).replace(".", ","));
  }
}
