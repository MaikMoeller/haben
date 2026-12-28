import {
  istOffenerPostenKonto,
  kalenderjahr,
  kalenderjahrZeitraum,
  zahlungsAnteil,
  type AufstellungBelegQuelle,
  type AufstellungKostenzeile,
  type AufstellungZeile,
  type EuerJournalZeile,
  type Kontenrahmen,
} from "@haben/core";
import { and, eq, gte, inArray, lt } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { type BelegZahlungsEreignis, belegZahlungsHistorie, offenerPosten, zwischenkontoAlsVorsteuer } from "../auswertungen/index.ts";
import { type Beleg, belege } from "./arbeitszimmer-belege.ts";
import { dokumentBuchungen, type Dokumentbuchung, ereignisZeilen, KENNZAHL, type Journalzeile } from "./arbeitszimmer-aufstellung-abfragen.ts";
import { type Ereignis, ereignisseDesJahres } from "./arbeitszimmer-aufstellung-ereignisse.ts";
import {
  anzeigeFuerTeil,
  anzeigeVoll,
  aufwandszeilen,
  bezeichnungAus,
  istVorsteuerzeile,
  KONTEN,
  quelleFuerDokument,
  quelleOhneDokument,
  wieInDerEuer,
  type Anzeige,
  type Zuordnung,
} from "./arbeitszimmer-aufstellung-zeilen.ts";

/*
 * Die Arbeitszimmer-Zeilen eines Jahres aus dem Journal (#3538): Ereignisse aus dem EÜR-Lauf (Zahlungsdatum, § 11 Abs. 2
 * EStG), Anteile der Teilzahlungen, Vorsteuer aus den gebuchten Vorsteuerzeilen und Belege ohne Zahlung. Der Lauf sammelt
 * in vier Schritten — Ziel-Belege, Nachlässe Dritter, direkt gebuchte Zeilen, Belege ohne Zahlung — in denselben Sammler.
 */

export interface KostenzeilenErgebnis {
  kosten: AufstellungZeile[];
  ohneZahlung: AufstellungZeile[];
  quellen: AufstellungBelegQuelle[];
  offen: AufstellungZeile[];
  ohnePosition: AufstellungZeile[];
  vorsteuerAbziehbar: number;
}

/** Die Ergebnisse des Laufs und die Belege, die die vier Schritte nachschlagen */
interface Sammler {
  kostenInJahr: AufstellungZeile[];
  ohneZahlungListe: AufstellungZeile[];
  offen: AufstellungZeile[];
  ohnePosition: AufstellungZeile[];
  quellen: Map<string, AufstellungBelegQuelle>;
  vorsteuerBetraege: number[];
}

/** Die aus dem Journal gelesenen Beziehungen, die die Schritte gemeinsam brauchen */
interface Bestand {
  ereignisse: readonly Ereignis[];
  /** Zahlungen früherer Jahre auf Belege, die im Jahr weiterbezahlt werden (fruehereZahlungen) */
  fruehere: readonly Ereignis[];
  zeilenVonEreignis: ReadonlyMap<string, Journalzeile[]>;
  buchungenVonDoc: ReadonlyMap<string, Dokumentbuchung[]>;
  belegMetadaten: ReadonlyMap<string, Beleg>;
  /** Je Beleg alle Zahlungen, die in der EÜR zählen, auch aus anderen Jahren; Skonto gehört nicht dazu */
  historie: ReadonlyMap<string, readonly BelegZahlungsEreignis[]>;
  jahresbeginn: string;
}

interface ZeilenAngaben {
  beleg: string;
  bezeichnung: string;
  datum: string | null;
  anzeige: Anzeige;
  betrieblich: number;
  konto: string;
  flaeche: AufstellungKostenzeile["flaeche"];
  zuordnung: Zuordnung | null;
}

/** Eine Quelle einmal in die Sammlung; alle Zeilen desselben Belegs teilen sie */
function quelleSetzen(sammler: Sammler, quelle: AufstellungBelegQuelle): void {
  if (!sammler.quellen.has(quelle.id)) sammler.quellen.set(quelle.id, quelle);
}

/** Eine Zeile der Aufstellung; Hinweise für mehrdeutige oder positionslose Zeilen hängen an ihrem Beleg */
function zeileBauen(sammler: Sammler, args: ZeilenAngaben): AufstellungZeile {
  const zeile: AufstellungZeile = {
    beleg: args.beleg,
    bezeichnung: args.bezeichnung,
    datum: args.datum,
    netto: args.anzeige.netto,
    steuer: args.anzeige.steuer,
    brutto: args.anzeige.brutto,
    betrieblich: args.betrieblich,
    privat: args.anzeige.privat,
    konto: args.konto,
    zeile: KENNZAHL,
    flaeche: args.flaeche,
  };
  if (args.zuordnung?.offen) sammler.offen.push(zeile);
  if (args.zuordnung?.ohnePosition) sammler.ohnePosition.push(zeile);
  return zeile;
}

/** Offener Posten eines Belegs aus seinen Belegbuchungen; null nach einem Storno */
const offenerBetrag = (kr: Kontenrahmen, zeilen: readonly Journalzeile[]) =>
  zeilen.filter((z) => offenerPosten(kr, z)).reduce((summe, z) => summe + z.debit - z.credit, 0);

/** Aufwandszeilen, die ein Ausgleich selbst bucht: Ein Nachlass eines Dritten (#1895) mindert den Aufwand des Belegs */
const eigenerAufwand = ({ zeilenVonEreignis }: Pick<Bestand, "zeilenVonEreignis">, ev: Ereignis) =>
  aufwandszeilen(ev.kontenrahmen, zeilenVonEreignis.get(ev.id) ?? [], undefined);

/**
 * Zahlungen eines Belegs von der ersten an, je mit ihrem Betrag und dem davor bezahlten, beide mit dem Vorzeichen des offenen
 * Postens, und dem Aufwand für das Arbeitszimmer in der EÜR bis einschließlich dieser Zahlung. Zahlungen in der Kasse und
 * der Zahltag eines privat bezahlten Belegs (#2147) stehen nicht in der Historie, ihr Betrag kommt aus ihrer Buchung.
 */
function zahlungenVon(bestand: Bestand, docId: string) {
  const { ereignisse, fruehere, zeilenVonEreignis, historie } = bestand;
  const bezahlt = new Map((historie.get(docId) ?? []).map((z) => [z.id, z.paid]));
  const ausBuchung = (ev: Ereignis) =>
    (zeilenVonEreignis.get(ev.id) ?? []).filter((z) => istOffenerPostenKonto(ev.kontenrahmen, z.account)).reduce((summe, z) => summe + z.debit - z.credit, 0);
  const zahlungen = [...fruehere, ...ereignisse]
    .filter((ev) => ev.documentId === docId && (ev.sourceType !== "ausbuchung" || bezahlt.has(ev.sourceId)))
    .sort((a, b) => a.date.localeCompare(b.date) || a.reihenfolge - b.reihenfolge)
    .map((ereignis) => ({
      ereignis,
      betrag: -(bezahlt.get(ereignis.sourceId) ?? ausBuchung(ereignis)),
      // Was der Ausgleich selbst am Aufwand bucht, steht in einer eigenen Zeile (nachlaesse)
      anteil: ereignis.arbeitszimmer - eigenerAufwand(bestand, ereignis).reduce((summe, z) => summe + z.linie, 0),
    }));
  return zahlungen.map((z, i) => ({
    ...z,
    bisher: zahlungen.slice(0, i).reduce((summe, davor) => summe + davor.betrag, 0),
    euer: zahlungen.slice(0, i + 1).reduce((summe, bis) => summe + bis.anteil, 0),
  }));
}

/** 1. Ziel-Belege (offener Posten): je Zahlungsereignis und Arbeitszimmer-Journalzeile eine Zeile am Ereignistag */
function zielBelege(sammler: Sammler, bestand: Bestand, zielIds: ReadonlySet<string>, hatEreignis: Set<string>): void {
  const { buchungenVonDoc, belegMetadaten } = bestand;
  for (const docId of zielIds) {
    const buchungen = buchungenVonDoc.get(docId) ?? [];
    if (buchungen.length === 0) continue;
    const alleZeilen = buchungen.flatMap((b) => b.zeilen);
    const kr = buchungen[0]!.kontenrahmen;
    const gesamt = offenerBetrag(kr, alleZeilen);
    // Storniert: Der Beleg zählt nicht (weder Zeilen noch „Ohne Zahlung“), wie in `wirkung` (euer-journal-wirkung.ts)
    if (gesamt === 0) continue;
    const beleg = belegMetadaten.get(docId);
    const quelle = quelleFuerDokument(docId, beleg);
    // Verteilzeilen ohne offene Posten, Zwischenkonto 1548→Vorsteuer; die Zeilen tragen ihre Buchungs-ID weiter (Spread)
    const verteilzeilen = zwischenkontoAlsVorsteuer(kr, alleZeilen) as unknown as Journalzeile[];
    const aufwand = aufwandszeilen(kr, verteilzeilen, beleg);
    if (aufwand.length === 0) continue;
    // Kumulierter Anteil je Aufwandszeile (Index in `verteilzeilen`) ab der ersten Zahlung, auch aus früheren Jahren: So
    // ergeben die Blätter zusammen in jeder Spalte den Beleg. Auf das Blatt kommen nur die Zahlungen des Jahres.
    const kumuliert = verteilzeilen.map(() => 0);
    // Das Journal rundet je Zeile, das Nebenbuch je Position Netto, Steuer und deren abziehbaren Teil
    const spielraum = verteilzeilen.length + 3 * (beleg?.positionen ?? 0);

    for (const { ereignis: ev, betrag, bisher, euer } of zahlungenVon(bestand, docId)) {
      if (betrag === 0) continue;
      const anteilZeilen = zahlungsAnteil(kr, verteilzeilen as EuerJournalZeile[], gesamt, betrag, bisher);
      const imJahr = ev.date >= bestand.jahresbeginn;
      // Vorsteuer aus den gebuchten Vorsteuerzeilen der Belegbuchung, anteilig zum Ereignis (Blocker 3.2)
      for (const [i, vz] of verteilzeilen.entries()) {
        if (!imJahr || !istVorsteuerzeile(kr, vz)) continue;
        const anteil = anteilZeilen[i]!;
        sammler.vorsteuerBetraege.push(anteil.debit - anteil.credit);
      }
      const anteile = wieInDerEuer(
        aufwand.map(({ index, linie }) => ({ index, linie, anteil: anteilZeilen[index]!.debit - anteilZeilen[index]!.credit })),
        // Bis zu dieser Zahlung gezählt: Was eine frühere über den Spielraum hinaus offen ließ, fehlt so nicht in der Summe
        euer - kumuliert.reduce((summe, anteil) => summe + anteil, 0),
        spielraum,
      );
      for (const { index, konto, linie, zuordnung } of aufwand) {
        const share = anteile.get(index)!;
        const bisherZeile = kumuliert[index]!;
        const danachZeile = bisherZeile + share;
        kumuliert[index] = danachZeile;
        if (share === 0 || !imJahr) continue;
        const anzeige = anzeigeFuerTeil(zuordnung, linie, bisherZeile, danachZeile, share);
        quelleSetzen(sammler, quelle);
        sammler.kostenInJahr.push(
          zeileBauen(sammler, {
            beleg: docId,
            bezeichnung: bezeichnungAus(zuordnung, beleg),
            datum: ev.date,
            anzeige,
            betrieblich: share,
            konto,
            flaeche: beleg?.flaeche ?? null,
            zuordnung,
          }),
        );
      }
      if (imJahr) hatEreignis.add(docId);
    }
  }
}

/** 2. Nachlässe Dritter auf Ziel-Belege: je Aufwandszeile der Ausbuchung eine eigene Zeile, die den Aufwand mindert, ohne Steuer */
function nachlaesse(sammler: Sammler, bestand: Bestand): void {
  for (const ev of bestand.ereignisse) {
    if (ev.documentId === null) continue;
    // Storniert: zählt nicht, wie in `zielBelege`; im Kontenrahmen der Belegbuchung, die Ausbuchung kann einen anderen haben
    const buchungen = bestand.buchungenVonDoc.get(ev.documentId) ?? [];
    const alleZeilen = buchungen.flatMap((b) => b.zeilen);
    if (offenerBetrag(buchungen[0]?.kontenrahmen ?? ev.kontenrahmen, alleZeilen) === 0) continue;
    const beleg = bestand.belegMetadaten.get(ev.documentId);
    for (const { konto, linie: betrieblich } of eigenerAufwand(bestand, ev)) {
      quelleSetzen(sammler, quelleFuerDokument(ev.documentId, beleg));
      sammler.kostenInJahr.push(
        zeileBauen(sammler, {
          beleg: ev.documentId,
          bezeichnung: `Nachlass eines Dritten: ${bezeichnungAus(null, beleg)}`,
          datum: ev.date,
          anzeige: anzeigeVoll(null, betrieblich),
          betrieblich,
          konto,
          flaeche: beleg?.flaeche ?? null,
          zuordnung: null,
        }),
      );
    }
  }
}

/** 3. Direkt gebuchte Zeilen (kein offener Posten): eine Zeile je Arbeitszimmer-Journalzeile am Buchungstag, volle Beträge */
function direktBuchungen(sammler: Sammler, bestand: Bestand, direktAlsDokument: Set<string>): void {
  const { ereignisse, zeilenVonEreignis, belegMetadaten } = bestand;
  for (const ev of ereignisse) {
    if (ev.documentId !== null) continue;
    const lines = zeilenVonEreignis.get(ev.id) ?? [];
    const belegKey = ev.sourceType === "document" ? ev.sourceId : `journal:${ev.id}`;
    const beleg = ev.sourceType === "document" ? belegMetadaten.get(ev.sourceId) : undefined;
    const kr = ev.kontenrahmen;
    const aufwand = aufwandszeilen(kr, lines, beleg);
    if (aufwand.length === 0) continue;
    if (ev.sourceType === "document") {
      quelleSetzen(sammler, quelleFuerDokument(ev.sourceId, beleg));
      direktAlsDokument.add(ev.sourceId);
    } else {
      quelleSetzen(sammler, quelleOhneDokument(belegKey));
    }
    // Vorsteuerzeilen derselben Buchung (Datum der Buchung)
    for (const z of lines) if (istVorsteuerzeile(kr, z)) sammler.vorsteuerBetraege.push(z.debit - z.credit);
    for (const { konto, linie: betrieblich, zuordnung } of aufwand) {
      const anzeige = anzeigeVoll(zuordnung, betrieblich);
      sammler.kostenInJahr.push(
        zeileBauen(sammler, {
          beleg: belegKey,
          bezeichnung: bezeichnungAus(zuordnung, beleg),
          datum: ev.date,
          anzeige,
          betrieblich,
          konto,
          flaeche: beleg?.flaeche ?? null,
          zuordnung,
        }),
      );
    }
  }
}

/** 4. Belege ohne Zahlung: Belegbuchung im Jahr, offener Posten, kein Ereignis im Jahr */
function ohneZahlungBelege(
  sammler: Sammler,
  bestand: Bestand,
  jahresBelegIds: ReadonlySet<string>,
  hatEreignis: ReadonlySet<string>,
  direktAlsDokument: ReadonlySet<string>,
): void {
  const { buchungenVonDoc, belegMetadaten } = bestand;
  for (const docId of jahresBelegIds) {
    if (hatEreignis.has(docId) || direktAlsDokument.has(docId)) continue;
    const buchungen = buchungenVonDoc.get(docId) ?? [];
    if (buchungen.length === 0) continue;
    const alleZeilen = buchungen.flatMap((b) => b.zeilen);
    const kr = buchungen[0]!.kontenrahmen;
    const gesamt = offenerBetrag(kr, alleZeilen);
    if (gesamt === 0) continue;
    const beleg = belegMetadaten.get(docId);
    const aufwand = aufwandszeilen(kr, alleZeilen, beleg);
    if (aufwand.length === 0) continue;
    quelleSetzen(sammler, quelleFuerDokument(docId, beleg));
    for (const { konto, linie: betrieblich, zuordnung } of aufwand) {
      const anzeige = anzeigeVoll(zuordnung, betrieblich);
      sammler.ohneZahlungListe.push(
        zeileBauen(sammler, {
          beleg: docId,
          bezeichnung: bezeichnungAus(zuordnung, beleg),
          datum: null,
          anzeige,
          betrieblich,
          konto,
          flaeche: beleg?.flaeche ?? null,
          zuordnung,
        }),
      );
    }
  }
}

/**
 * Zahlungen aus früheren Jahren auf Arbeitszimmer-Belege, die im Jahr weiterbezahlt werden, mit ihrem Betrag aus der EÜR
 * jener Jahre. Ohne solche Raten, dem Normalfall, kostet das keinen weiteren EÜR-Lauf.
 */
async function fruehereZahlungen({ historie, buchungenVonDoc, jahresbeginn }: Pick<Bestand, "historie" | "buchungenVonDoc" | "jahresbeginn">, q: Db | Tx) {
  const jahre = new Set<number>();
  for (const [docId, zahlungen] of historie) {
    if (!(buchungenVonDoc.get(docId) ?? []).some((b) => b.zeilen.some((z) => KONTEN.includes(z.account)))) continue;
    for (const z of zahlungen) if (z.date < jahresbeginn) jahre.add(kalenderjahr(z.date));
  }
  const result: Ereignis[] = [];
  for (const jahr of [...jahre].sort((a, b) => a - b))
    result.push(...(await ereignisseDesJahres(jahr, q)).filter((ev) => ev.documentId !== null && historie.has(ev.documentId)));
  return result;
}

/**
 * Die Zeilen der Aufstellung aus dem Journal (#3538): Ereignisse und ihr Betrag aus dem EÜR-Lauf, je Beleg nach
 * `zahlungsAnteil` auf die Journalzeilen verteilt, die Vorsteuer aus den gebuchten Vorsteuerzeilen der Buchungen und die
 * Belege ohne Zahlung.
 * Pauschalenbuchungen zählen nicht als Aufwand.
 */
export async function kostenzeilen(year: number, q: Db | Tx): Promise<KostenzeilenErgebnis> {
  const e = schema.journalEntries;
  const l = schema.journalLines;
  const zeitraum = kalenderjahrZeitraum(year);
  const naechstesJahr = kalenderjahrZeitraum(year + 1);

  const ereignisse = await ereignisseDesJahres(year, q);

  // Kandidaten für Belege: Ziele der Ereignisse, direkt gebuchte Dokumente und Belegbuchungen des Jahres (für „ohne Zahlung“)
  const zielIds = new Set(ereignisse.flatMap((ev) => (ev.documentId === null ? [] : [ev.documentId])));
  const direktDokumentIds = new Set(ereignisse.filter((ev) => ev.documentId === null && ev.sourceType === "document").map((ev) => ev.sourceId));
  const jahresBelegIds = new Set(
    (
      await q
        .select({ sourceId: e.sourceId })
        .from(e)
        .innerJoin(l, eq(l.entryId, e.id))
        .where(and(eq(e.sourceType, "document"), gte(e.date, zeitraum.von), lt(e.date, naechstesJahr.von), inArray(l.account, KONTEN)))
    ).map((r) => r.sourceId),
  );
  const kandidaten = [...new Set([...zielIds, ...direktDokumentIds, ...jahresBelegIds])];
  const buchungenVonDoc = await dokumentBuchungen(kandidaten, q);
  const belegMetadaten = await belege(kandidaten, q);
  const historie = await belegZahlungsHistorie(q, [...zielIds]);
  const jahresbeginn = zeitraum.von;
  const fruehere = await fruehereZahlungen({ historie, buchungenVonDoc, jahresbeginn }, q);
  const ereignisIds = [...new Set([...fruehere, ...ereignisse].filter((ev) => ev.sourceType !== "verrechnung").map((ev) => ev.id))];
  const zeilenVonEreignis = await ereignisZeilen(ereignisIds, q);

  const sammler: Sammler = { kostenInJahr: [], ohneZahlungListe: [], offen: [], ohnePosition: [], quellen: new Map(), vorsteuerBetraege: [] };
  const bestand: Bestand = { ereignisse, fruehere, zeilenVonEreignis, buchungenVonDoc, belegMetadaten, historie, jahresbeginn };
  const hatEreignis = new Set<string>();
  const direktAlsDokument = new Set<string>();
  zielBelege(sammler, bestand, zielIds, hatEreignis);
  nachlaesse(sammler, bestand);
  direktBuchungen(sammler, bestand, direktAlsDokument);
  ohneZahlungBelege(sammler, bestand, jahresBelegIds, hatEreignis, direktAlsDokument);

  return {
    kosten: sammler.kostenInJahr,
    ohneZahlung: sammler.ohneZahlungListe,
    quellen: [...sammler.quellen.values()],
    offen: sammler.offen,
    ohnePosition: sammler.ohnePosition,
    vorsteuerAbziehbar: sammler.vorsteuerBetraege.reduce((summe, betrag) => summe + betrag, 0),
  };
}
