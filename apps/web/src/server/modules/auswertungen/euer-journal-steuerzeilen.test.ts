import { euerKostenanteile } from "@haben/core";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import type { Rechnungskosten, rechnungsAnteile } from "./euer-journal-anteile.ts";
import type { Verrechnung } from "./euer-journal-ausgleiche.ts";
import type { Buchung, Zeile } from "./euer-journal-buchungen.ts";

/*
 * Mit Leistungsdatum hängt jede Umbuchung von „nicht fällig“ der Rechnung weitere Steuerzeilen an. Hat sie Korrektur und
 * Ausbuchung, ändert das keinen Anteil je Kostenstelle (steuerJeSchluessel, #3907). Die Einfuhr braucht die Umgebung der
 * Testdatenbank, gerechnet wird ohne.
 */
interface Position {
  satz: 1900 | 700;
  netto: number;
  kost1: string | null;
}
const KONTEN = {
  1900: { erloes: "8400", nichtFaellig: "1766", faellig: "1776", taxCode: "USt19" },
  700: { erloes: "8300", nichtFaellig: "1761", faellig: "1771", taxCode: "USt7" },
} as const;

/** Buchungszeilen einer Rechnung (netto > 0) oder Korrektur; `umgebucht`: Teile der Umsatzsteuer, die nacheinander fällig wurden */
function zeilen(positionen: Position[], umgebucht: number[]): Zeile[] {
  return ([1900, 700] as const).flatMap((satz) => {
    const { erloes, nichtFaellig, faellig, taxCode } = KONTEN[satz];
    const teile = positionen.filter((p) => p.satz === satz);
    if (teile.length === 0) return [];
    const mitKost = teile.some((p) => p.kost1);
    const zeile = (account: string, haben: number, nach: number[]): Zeile => {
      const kostenanteile = euerKostenanteile(
        teile.map((p, i) => ({ kost1: p.kost1, kost2: null, betrag: -nach[i]! })),
        -haben,
      );
      return { account, taxCode, debit: Math.max(-haben, 0), credit: Math.max(haben, 0), ...(mitKost && kostenanteile ? { kostenanteile } : {}) };
    };
    const netto = teile.map((p) => p.netto);
    const steuer = netto.map((n) => (n * satz) / 10_000);
    const summe = (werte: number[]) => werte.reduce((s, x) => s + x, 0);
    return [
      zeile(erloes, summe(netto), netto),
      zeile(nichtFaellig, summe(steuer), steuer),
      ...umgebucht.flatMap((teil) => {
        const betrag = Math.round(summe(steuer) * teil);
        return [zeile(nichtFaellig, -betrag, steuer), zeile(faellig, betrag, steuer)];
      }),
    ];
  });
}

const offen = (z: Zeile[]) => z.reduce((s, x) => s + x.credit - x.debit, 0);

const buchung = (id: string, position: number, betrag: number, konto = "1200", reversesId: string | null = null): Buchung => ({
  id,
  date: "2026-01-03",
  reversesId,
  position,
  kontenrahmen: "SKR03",
  sourceType: konto === "1200" ? "allocation" : "ausbuchung",
  sourceId: id,
  zeilen: [
    { account: konto, debit: Math.max(betrag, 0), credit: Math.max(-betrag, 0), taxCode: null },
    { account: "1400", debit: Math.max(-betrag, 0), credit: Math.max(betrag, 0), taxCode: null },
  ],
});

const verrechnung = (id: string, position: number, betrag: number, korrektur: Zeile[]): Verrechnung => ({
  id,
  gegen: "korrektur",
  date: "2026-01-03",
  position,
  kontenrahmen: "SKR03",
  zeilen: korrektur,
  gesamt: offen(korrektur),
  betrag,
});

const RECHNUNG: Position[] = [
  { satz: 1900, netto: 60_100, kost1: "A" },
  { satz: 1900, netto: 40_300, kost1: "B" },
  { satz: 700, netto: 9_700, kost1: "C" },
];
/** Rechnet von Anfang an je Steuerschlüssel, ohne Berichtigung */
const JE_SCHLUESSEL = { ab: 0, zahlungenMelden: true };
const UMBUCHUNGEN = [[1], [0.37, 0.21], [0.37, 0.21, 0.42]];

describe.skipIf(!testDatabaseUrl)("Steuerzeilen einer umgebuchten Rechnung (#3907)", () => {
  type Umstaende = NonNullable<Parameters<typeof rechnungsAnteile>[4]>;

  /** Je Buchung ihre Wirkung je Kostenstelle, Entgelt und Umsatzsteuer je Satz getrennt */
  async function wirkungen(rechnung: Zeile[], ausgleiche: Buchung[], umstaende: Umstaende) {
    const { rechnungsAnteile } = await import("./euer-journal-anteile.ts");
    const kosten: Rechnungskosten = new Map();
    rechnungsAnteile("SKR03", rechnung, offen(rechnung), ausgleiche, { ...umstaende, kosten });
    return new Map(
      [...kosten].map(([id, jeZeile]) => {
        const je = new Map<string, number>();
        rechnung.forEach((z, i) => {
          for (const { kost1, betrag } of jeZeile[i] ?? []) {
            const key = `${z.account.startsWith("8") ? "Entgelt" : "USt"} ${z.taxCode} ${kost1}`;
            je.set(key, (je.get(key) ?? 0) + betrag);
          }
        });
        return [id, Object.fromEntries([...je].filter(([, betrag]) => betrag !== 0).sort())];
      }),
    );
  }

  const KORREKTUREN = [
    { name: "nimmt eine Position zurück", positionen: [{ satz: 1900, netto: -40_300, kost1: "B" }] },
    { name: "steht auf keiner Kostenstelle", positionen: [{ satz: 1900, netto: -40_300, kost1: null }] },
    {
      name: "mindert zwei Sätze",
      positionen: [
        { satz: 1900, netto: -13_700, kost1: "B" },
        { satz: 700, netto: -3_300, kost1: "C" },
      ],
    },
  ] satisfies { name: string; positionen: Position[] }[];

  it.each(KORREKTUREN)("Die Korrektur $name: Weitere Umbuchungen ändern keinen Anteil", async ({ positionen }) => {
    const korrektur = (umgebucht: number[]) => zeilen(positionen, umgebucht);
    const ganz = -offen(korrektur([]));
    const ablauf = [buchung("skonto", 3, 1_234, "8736"), buchung("teil", 4, 23_457), buchung("zweiter Teil", 5, 5_001)];
    const rechne = (umgebucht: number[]) =>
      wirkungen(zeilen(RECHNUNG, umgebucht), ablauf, {
        verrechnungen: [verrechnung("v1", 1, 7_777, korrektur(umgebucht)), verrechnung("v2", 2, ganz - 9_999, korrektur(umgebucht))],
        korrektur: { ab: 3, zahlungenMelden: false },
      });
    const vorher = await rechne([]);
    for (const umgebucht of UMBUCHUNGEN) expect(await rechne(umgebucht)).toEqual(vorher);
  });

  it.each(KORREKTUREN)("Die Korrektur $name: Ohne Umbuchung rechnet es wie je Zeile", async ({ positionen }) => {
    const ablauf = [buchung("davor", 1, 10_001), buchung("danach", 3, 23_457)];
    const verrechnungen = [verrechnung("v", 2, 7_777, zeilen(positionen, []))];
    const jeZeile = await wirkungen(zeilen(RECHNUNG, []), ablauf, { verrechnungen });
    expect(await wirkungen(zeilen(RECHNUNG, []), ablauf, { verrechnungen, korrektur: JE_SCHLUESSEL })).toEqual(jeZeile);
  });

  it("Eine Zahlung vor der Ausbuchung bleibt auf den Cent, wie sie ohne sie war", async () => {
    const korrektur = zeilen([{ satz: 1900, netto: -40_300, kost1: "B" }], [0.37, 0.21]);
    const rechnung = zeilen(RECHNUNG, [0.37, 0.21]);
    const verrechnungen = [verrechnung("v", 2, -offen(korrektur), korrektur)];
    const davor = [buchung("erste", 1, 1_000), buchung("zweite", 3, 1_111)];
    const ohne = await wirkungen(rechnung, davor, { verrechnungen });
    // Je Steuerschlüssel gerechnet wären es −206 und 59
    expect(ohne.get("zweite")).toMatchObject({ "USt USt19 A": -205, "USt USt19 B": 58 });
    const mit = await wirkungen(rechnung, [...davor, buchung("skonto", 4, 1_234, "8736")], { verrechnungen, korrektur: { ab: 4, zahlungenMelden: false } });
    expect(mit.get("erste")).toEqual(ohne.get("erste"));
    expect(mit.get("zweite")).toEqual(ohne.get("zweite"));
  });

  it("Ein neuer Satz der Korrektur geht von der Umsatzsteuer ab, die mit ihm schon auf der Rechnung steht", async () => {
    const { mitNeuenSaetzen } = await import("./euer-journal-anteile.ts");
    const korrektur = zeilen([{ satz: 700, netto: -9_700, kost1: "A" }], [1]);
    const v = verrechnung("v", 1, 5_000, korrektur);
    const nur19 = zeilen(RECHNUNG.slice(0, 2), []);
    const zu7: Zeile = { account: "1761", taxCode: "USt7", debit: 0, credit: 679, kostenanteile: [{ kost1: "A", kost2: null, betrag: -679 }] };
    const rechnung = mitNeuenSaetzen("SKR03", [...nur19, zu7], [v]);
    const zahlung = [buchung("zahlung", 2, 20_000)];
    const jeZeile = await wirkungen(rechnung, zahlung, { verrechnungen: [v] });
    expect(jeZeile.get("zahlung")).toHaveProperty("USt USt7 A");
    expect(await wirkungen(rechnung, zahlung, { verrechnungen: [v], korrektur: JE_SCHLUESSEL })).toEqual(jeZeile);
  });

  it("Eine aufgehobene Rücklastschrift nimmt auch auf den Steuerkonten genau ihren Anteil zurück", async () => {
    const { rechnungsAnteile } = await import("./euer-journal-anteile.ts");
    const rechnung = zeilen(RECHNUNG, [0.37]);
    const gesamt = offen(rechnung);
    const ablauf = [
      buchung("zahlung", 1, gesamt - 1_000),
      buchung("Rücklastschrift", 2, -30_000),
      buchung("skonto", 3, 1_000, "8736"),
      buchung("aufgehoben", 4, 30_000, "1200", "Rücklastschrift"),
    ];
    const anteile = rechnungsAnteile("SKR03", rechnung, gesamt, ablauf, { korrektur: { ab: 3, zahlungenMelden: false } });
    expect(anteile.get("aufgehoben")).toEqual(anteile.get("Rücklastschrift")!.map((anteil) => 0 - anteil));
  });

  // Buchungszeilen kommen ohne feste Reihenfolge
  it.each([false, true])("Die Umsatzsteuer eines ganz zurückgenommenen Satzes steht auf dem Konto der fälligen (Zeilen umgekehrt: %s)", async (umgekehrt) => {
    const { rechnungsAnteile } = await import("./euer-journal-anteile.ts");
    const positionen: Position[] = [RECHNUNG[0]!, RECHNUNG[2]!];
    const rechnung = zeilen(positionen, [0.37, 0.21]);
    if (umgekehrt) rechnung.reverse();
    const korrektur = zeilen([{ ...RECHNUNG[2]!, netto: -9_700 }], [0.37, 0.21]);
    const zahlung: Buchung = {
      ...buchung("zahlung", 3, 13_013),
      anteile: [
        { rate: 1900, base: 10_000, tax: 1_900 },
        { rate: 700, base: 1_040, tax: 73 },
      ],
    };
    const anteile = rechnungsAnteile("SKR03", rechnung, offen(rechnung), [buchung("skonto", 2, 1_234, "8736"), zahlung], {
      verrechnungen: [verrechnung("v", 1, -offen(korrektur), korrektur)],
      korrektur: { ab: 2, zahlungenMelden: true },
    });
    const jeKonto: Record<string, number> = {};
    rechnung.forEach((z, i) => {
      jeKonto[z.account] = (jeKonto[z.account] ?? 0) + anteile.get("zahlung")![i]!;
    });
    expect(jeKonto).toMatchObject({ 8400: -10_000, 1776: -1_900, 8300: -1_040, 1771: -73 });
  });
});
