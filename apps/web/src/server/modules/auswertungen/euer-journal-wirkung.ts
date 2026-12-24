import {
  ACCOUNTS,
  euerAusZeilen,
  isExternalSettlementPayment,
  istImportGeldkonto,
  istAusbuchung,
  istUstAufrechnung,
  istUstVerrechnung,
  kalenderjahr,
  kontenAnteilig,
  leereEuerAusJournal,
  zahlungsAnteil,
  type EuerAusJournal,
  type EuerHerkunft,
  type Kontenrahmen,
} from "@haben/core";
import type { Db, Tx } from "../../db/index.ts";
import type { Verrechnung as RechnungsVerrechnung } from "./euer-journal-ausgleiche.ts";
import { type Buchung, offenerPosten, ohneVorgetrageneUst, type Zeile, zwischenkontoAlsVorsteuer } from "./euer-journal-buchungen.ts";
import { belegTeilzahlung, nachbauHinweis, uebernommeneZeilen, type BelegNebenbuch } from "./euer-journal-nebenbuch.ts";
import { offenerSaldo as offen, rechnungsAnteile, type Rechnungskosten } from "./euer-journal-anteile.ts";
import type { importAnteile } from "./euer-import.ts";
import { kleinunternehmerForMonth } from "../stammdaten/index.ts";
import { belegKostenwirkungen } from "./euer-beleg-kosten.ts";
import type { belegZahlungsHistorie } from "./euer-belegzahlungen.ts";

/*
 * Was eine Buchung bzw. eine Verrechnung in der EÜR aus dem Journal bewirkt (euerAusJournal in euer-journal.ts), mit den
 * Daten, die euerAusJournal für das Jahr einmal lädt (EuerLauf).
 */

export interface Ziel {
  invoiceId: string | null;
  documentId: string | null;
  loanId?: string | null;
  kategorie?: string | null;
}

/**
 * Herkunft einer Buchung in der EÜR: Pauschale, Anlage (auch ein Beleg der Kategorie Anlage ohne offenen Posten, etwa privat
 * bezahlt; sein GWG-Konto ist Anlagevermögen, #1397), Zahlung auf ein Darlehen für Anlagevermögen oder sonst
 */
const herkunftVon = (b: Buchung, ziel: Ziel | undefined, anlageDarlehen: ReadonlySet<string>, anlagen: ReadonlySet<string>): EuerHerkunft => {
  if (b.sourceType === "import" && b.zeilen.reduce((saldo, z) => saldo + (istImportGeldkonto(b.kontenrahmen, z.account) ? z.debit - z.credit : 0), 0) !== 0)
    return "importZahlung";
  if (b.sourceType === "allocation" && (ziel?.kategorie === "kartenCashback" || ziel?.kategorie === "sonstigeErtraege")) return ziel.kategorie;
  if (b.sourceType === "pauschaleArbeitszimmer" || b.sourceType === "pauschale") return b.sourceType;
  if (b.sourceType === "asset" || b.sourceType === "fahrzeug") return "asset";
  if (b.sourceType === "document" && anlagen.has(b.sourceId)) return "anlage";
  return ziel?.loanId && anlageDarlehen.has(ziel.loanId) ? "darlehenAnlagevermoegen" : "sonst";
};

/**
 * Verrechnung zweier Belege (#274): Gutschrift und Rechnung gleichen sich gegenseitig, ohne dass Geld fließt. In der EÜR
 * wirkt sie wie eine Zahlung auf jeden der beiden Belege, am Tag der Aufrechnung; gebucht wird sie nicht (Verbindlichkeiten
 * an Verbindlichkeiten), deshalb steht sie nur in `document_settlements`.
 */
export interface Verrechnung {
  id: string;
  dokumentId: string;
  date: string;
  /** Betrag wie gespeichert: negativ beim Beleg, positiv bei der Gutschrift; ausgeglichen ist `-betrag` */
  betrag: number;
}

interface Ursprung {
  /** Kontenrahmen der ausgeglichenen Buchung; er kann zum Jahreswechsel gewechselt haben */
  kontenrahmen: Kontenrahmen;
  zeilen: Zeile[];
  gesamt: number;
  herkunft: EuerHerkunft;
  /** Rechnung: Anteil jeder ausgleichenden Buchung an den Zeilen, wie gespeichert (settlementTaxShares) */
  anteile?: Map<string, number[]>;
  kosten?: Rechnungskosten;
  beleg?: BelegNebenbuch;
  belegKosten?: ReturnType<typeof belegKostenwirkungen>;
  /** Übernommen und nicht nachzubauen: steht statt der fehlenden Wirkung in der EÜR (nachbauHinweis) */
  hinweis?: string;
}

/** Was euerAusJournal für ein Jahr geladen hat, und was die Wirkungen dabei zählen */
export interface EuerLauf {
  year: number;
  q: Db | Tx;
  kuMonate: boolean[];
  importiert: Awaited<ReturnType<typeof importAnteile>>;
  zielVon: Map<string, Ziel>;
  anlageDarlehen: Set<string>;
  gebuchtVon: { invoice: Map<string, Buchung[]>; document: Map<string, Buchung[]> };
  ausgleicheVon: Map<string, Buchung[]>;
  verrechnungenVon: Map<string, RechnungsVerrechnung[]>;
  nebenbuchVon: Map<string, BelegNebenbuch>;
  anlagen: Set<string>;
  /** Rechnungen mit „Verkauf aus dem Anlagevermögen“ (#2022) */
  anlagenverkaeufe: Set<string>;
  /** Rechnungen über eine Leistung aus einem Jahr vor dem Wechsel zum Kleinunternehmer (#2938): keine Einnahmen als Kleinunternehmer */
  regelVorWechsel: Set<string>;
  zaehler: { ungeklaerteImporte: number };
  /** GmbH und UG: Importe auf Erfolgskonten ohne Zeile zählen nach dem GuV-Posten des Kontos (#2650, sonstigeNachKontoart) */
  nachKontoart: boolean;
  ursprung: Map<string, Ursprung>;
  /** Für die BWA (#1635): die Wirkungen mit ihren Konten (EuerAusJournal.konten) */
  mitKonten?: boolean;
  mitKostenstellen?: boolean;
  belegHistorie?: Awaited<ReturnType<typeof belegZahlungsHistorie>>;
  kuHistorie: Map<string, Promise<boolean>>;
}

const alsZeilen = (zeilen: Zeile[], anteil: number[], kosten?: ReturnType<Rechnungskosten["get"]>): Zeile[] =>
  zeilen.map((z, i) => ({
    ...z,
    debit: Math.max(anteil[i]!, 0),
    credit: Math.max(-anteil[i]!, 0),
    kostenanteile: kosten?.[i] ?? z.kostenanteile,
  }));

const umgekehrt = (zeilen: Zeile[]) =>
  zeilen.map((z) => ({
    ...z,
    debit: z.credit,
    credit: z.debit,
    kostenanteile: z.kostenanteile?.map((teil) => ({ ...teil, betrag: -teil.betrag })),
  }));

/** Summiert die Wirkung `von` in `nach`, bei einer aufgehobenen Zuordnung mit umgekehrtem Vorzeichen */
export function dazu(nach: EuerAusJournal, von: EuerAusJournal, vorzeichen: 1 | -1 = 1) {
  if (von.importHinweise) {
    nach.importHinweise ??= new Map();
    for (const [text, key] of von.importHinweise) nach.importHinweise.set(text, key);
  }
  for (const [key, betrag] of Object.entries(von.zeilen) as [keyof EuerAusJournal["zeilen"], number][])
    nach.zeilen[key] = (nach.zeilen[key] ?? 0) + vorzeichen * betrag;
  if (von.anlagenverkauf) nach.anlagenverkauf = (nach.anlagenverkauf ?? 0) + vorzeichen * von.anlagenverkauf;
  if (von.importEuUst) nach.importEuUst = (nach.importEuUst ?? 0) + vorzeichen * von.importEuUst;
  if (von.importKuAbzuege) nach.importKuAbzuege = (nach.importKuAbzuege ?? 0) + vorzeichen * von.importKuAbzuege;
  nach.bewirtungNichtAbziehbar += vorzeichen * von.bewirtungNichtAbziehbar;
  nach.geschenkeNichtAbziehbar += vorzeichen * von.geschenkeNichtAbziehbar;
  nach.gewerbesteuerNichtAbziehbar += vorzeichen * von.gewerbesteuerNichtAbziehbar;
  if (nach.konten && von.konten)
    for (const k of von.konten) {
      nach.konten.push({
        ...k,
        betrag: vorzeichen * k.betrag,
        ...(k.kostenanteile && vorzeichen === -1 ? { kostenanteile: k.kostenanteile.map((teil) => ({ ...teil, betrag: -teil.betrag })) } : {}),
      });
    }
}

/**
 * Rechnung bzw. Beleg, den eine Zahlung ausgleicht, einmal je Lauf aufbereitet. `ohneStorno`: nur die Buchung selbst, ohne
 * ihre Gegenbuchung; so wirkt die getrennte Zahlung eines bar oder privat bezahlten Belegs (#2147) wie dessen frühere eine
 * Buchung im Jahr der Zahlung, und ihr Storno im Jahr des Stornos, auch wenn das ein späteres ist.
 */
async function ursprungVon(l: EuerLauf, typ: "invoice" | "document", id: string, kr: Kontenrahmen, ohneStorno = false): Promise<Ursprung> {
  const key = `${typ}|${id}${ohneStorno ? "|ohneStorno" : ""}`;
  const vorhanden = l.ursprung.get(key);
  if (vorhanden) return vorhanden;
  const gebucht = (l.gebuchtVon[typ].get(id) ?? []).filter((b) => !ohneStorno || b.reversesId === null);
  const kontenrahmen = gebucht[0]?.kontenrahmen ?? kr;
  const alle = gebucht.flatMap((b) => b.zeilen);
  const istUebernommen = gebucht.length === 0 || alle.some((z) => z.account === ACCOUNTS[kontenrahmen].saldenvortrag);
  // Aus Lexoffice übernommen: verteilt wird auf die Zeilen, die Haben gebucht hätte
  const ersatz = istUebernommen ? await uebernommeneZeilen(l.q, typ, id, kontenrahmen) : null;
  const zeilen = ersatz?.zeilen ?? zwischenkontoAlsVorsteuer(kontenrahmen, alle);
  const gesamt = ersatz ? ersatz.gesamt : alle.filter((z) => offenerPosten(kontenrahmen, z)).reduce((s, z) => s + z.debit - z.credit, 0);
  const herkunft: EuerHerkunft =
    typ === "document" && l.anlagen.has(id) ? "anlage" : typ === "invoice" && l.anlagenverkaeufe.has(id) ? "anlagenverkauf" : "sonst";
  const kosten: Rechnungskosten | undefined = l.mitKostenstellen ? new Map() : undefined;
  const u: Ursprung = {
    kontenrahmen,
    zeilen,
    gesamt,
    herkunft,
    ...(typ === "invoice" && gesamt !== 0
      ? { anteile: rechnungsAnteile(kontenrahmen, zeilen, gesamt, l.ausgleicheVon.get(id) ?? [], l.verrechnungenVon.get(id) ?? [], kosten), kosten }
      : {}),
    ...(typ === "document" ? { beleg: l.nebenbuchVon.get(id) } : {}),
    ...(istUebernommen && !ersatz ? { hinweis: await nachbauHinweis(l.q, typ, id) } : {}),
  };
  if (typ === "document" && !ohneStorno && gesamt !== 0 && zeilen.some((z) => z.kostenanteile)) {
    u.belegKosten = await vorherigeBelegkosten(l, u, id);
  }
  l.ursprung.set(key, u);
  return u;
}

/** Hinweis eines nicht nachzubauenden Postens wie der an Importkonten (importHinweise) */
function mitHinweis(summe: EuerAusJournal, u: Ursprung, key: "sonstigeEinnahmen" | "sonstigeAusgaben"): EuerAusJournal {
  if (u.hinweis) summe.importHinweise = new Map(summe.importHinweise).set(u.hinweis, key);
  return summe;
}

/** Was eine Verrechnung zweier Belege bewirkt: wie eine Zahlung von `-betrag` auf den Beleg, ohne eigene Buchung */
export async function wirkungVerrechnung(l: EuerLauf, v: Verrechnung, belegKontenrahmen: Kontenrahmen): Promise<EuerAusJournal> {
  const u = await ursprungVon(l, "document", v.dokumentId, belegKontenrahmen);
  if (u.hinweis || u.gesamt === 0) return mitHinweis(leereEuerAusJournal(l.mitKonten), u, "sonstigeAusgaben");
  // betrag trägt das Vorzeichen des offenen Postens wie eine Buchung, ausgeglichen ist das Umgekehrte
  const kleinunternehmer = l.kuMonate[Number(v.date.slice(5, 7)) - 1];
  return kostenDesZahlungsereignisses(u, v.id, beitragZurBelegzahlung(u, l.year, -v.betrag, v.id, kleinunternehmer, l.mitKonten));
}

/**
 * Zahlung auf einen Beleg, gerundet über das Nebenbuch (belegTeilzahlung). Für die BWA (#1635) mit den Konten seiner
 * Buchungszeilen anteilig, sonst fehlten Vorsteuer und Kosten im Kontennachweis ihr Konto.
 */
function nebenbuchZahlung(
  u: Ursprung,
  beleg: BelegNebenbuch,
  year: number,
  paid: number,
  summe: EuerAusJournal,
  eventId: string,
  kleinunternehmer: boolean | undefined,
): void {
  if (!summe.konten) {
    belegTeilzahlung(year, beleg, paid, summe, eventId);
    return;
  }
  const teil = belegTeilzahlung(year, beleg, paid, leereEuerAusJournal(), eventId);
  const { bewirtungNichtAbziehbar, geschenkeNichtAbziehbar, gewerbesteuerNichtAbziehbar } = teil;
  teil.konten = kontenAnteilig(
    u.kontenrahmen,
    u.zeilen,
    u.herkunft,
    { ...teil.zeilen, bewirtungNichtAbziehbar, geschenkeNichtAbziehbar, gewerbesteuerNichtAbziehbar },
    kleinunternehmer,
  );
  dazu(summe, teil);
}

function beitragZurBelegzahlung(u: Ursprung, year: number, paid: number, id: string, ku: boolean | undefined, mitKonten?: boolean) {
  const summe = leereEuerAusJournal(mitKonten);
  if (u.beleg && (u.beleg.effects?.has(id) || -paid !== u.gesamt)) nebenbuchZahlung(u, u.beleg, year, paid, summe, id, ku);
  else euerAusZeilen(u.kontenrahmen, zahlungsAnteil(u.kontenrahmen, u.zeilen, u.gesamt, -paid), u.herkunft, summe, ku);
  return summe;
}

async function vorherigeBelegkosten(l: EuerLauf, u: Ursprung, id: string) {
  const historie = l.belegHistorie?.get(id) ?? [];
  const ereignisse = await Promise.all(
    historie.map(async (ereignis) => {
      const year = kalenderjahr(ereignis.date);
      const monat = Number(ereignis.date.slice(5, 7));
      const periode = ereignis.date.slice(0, 7);
      if (year !== l.year && !l.kuHistorie.has(periode)) l.kuHistorie.set(periode, kleinunternehmerForMonth(year, monat, l.q));
      const ku = year === l.year ? l.kuMonate[monat - 1] : await l.kuHistorie.get(periode);
      const beitrag = beitragZurBelegzahlung(u, year, ereignis.paid, ereignis.id, ku, true);
      return { id: ereignis.id, reversesId: ereignis.reversesId, konten: beitrag.konten ?? [] };
    }),
  );
  const grundlage = euerAusZeilen(u.kontenrahmen, u.zeilen, u.herkunft, leereEuerAusJournal(true)).konten ?? [];
  return belegKostenwirkungen(grundlage, ereignisse);
}

function kostenDesZahlungsereignisses(u: Ursprung, id: string, beitrag: EuerAusJournal): EuerAusJournal {
  const konten = u.belegKosten?.get(id);
  if (!konten || !beitrag.konten) return beitrag;
  // Kostenstellen zerlegen den amtlichen Kontonachweis, eine abweichend berechnete Vorgeschichte ersetzt ihn nicht.
  const summen = (zeilen: NonNullable<EuerAusJournal["konten"]>) => {
    const result = new Map<string, number>();
    for (const z of zeilen) {
      const key = JSON.stringify([z.zeile, z.kontenrahmen, z.konto]);
      result.set(key, (result.get(key) ?? 0) + z.betrag);
    }
    return result;
  };
  const geplant = summen(konten);
  const tatsaechlich = summen(beitrag.konten);
  if (geplant.size === tatsaechlich.size && [...tatsaechlich].every(([key, betrag]) => geplant.get(key) === betrag)) beitrag.konten = konten;
  return beitrag;
}

/** Was eine Buchung in der EÜR bewirkt */
export async function wirkung(l: EuerLauf, b: Buchung): Promise<EuerAusJournal> {
  const summe = leereEuerAusJournal(l.mitKonten);
  // Freigabe zum Leistungsdatum (#693): nur eine Umbuchung vom Zwischenkonto auf die Vorsteuer, kein Abfluss
  if (b.sourceType === "freigabe") return summe;
  const kr = b.kontenrahmen;
  const kleinunternehmer = l.kuMonate[Number(b.date.slice(5, 7)) - 1];
  const ziel = l.zielVon.get(b.sourceId);
  const ausgeglichen = offen(b);
  const hatOffenenPosten = b.zeilen.some((z) => offenerPosten(kr, z));
  const importAnteil = l.importiert.get(b.id);
  if (b.sourceType === "import" && !importAnteil && isExternalSettlementPayment(kr, b.zeilen)) l.zaehler.ungeklaerteImporte++;
  // Rechnung bzw. Beleg auf Ziel: wirkt erst mit der Zahlung
  if (
    hatOffenenPosten &&
    (b.sourceType === "invoice" || b.sourceType === "document" || b.sourceType === "asset" || (b.sourceType === "import" && !importAnteil))
  )
    return summe;
  if (istAusbuchung(kr, b.zeilen)) return summe;
  // Umbuchung der Steuersalden auf die Verrechnungskonten, etwa im Abschluss der Kanzlei (#2647): Es fließt kein Geld
  // (§ 11 EStG). Hier und nicht in euerAusZeilen: Der Anteil einer Zahlung an einer Verbindlichkeit auf 1780 sähe genauso aus.
  if (istUstVerrechnung(kr, b.zeilen) && !istUstAufrechnung(kr, b.zeilen)) return summe;
  // Der bestätigte Zahlungsbezug gilt auch über Geldtransit oder ein Privatkonto für beide Seiten der Steuerumbuchung.
  const herkunft = importAnteil ? "importZahlung" : herkunftVon(b, ziel, l.anlageDarlehen, l.anlagen);
  // Eigene Zeilen der Buchung (Kursdifferenz, Umbuchung der Umsatzsteuer, die sich aufhebt) nach ihren Konten
  const eigene = zwischenkontoAlsVorsteuer(kr, ohneVorgetrageneUst(b));
  const umkehr = b.sourceType === "allocation" && b.reversesId !== null;
  // Rücknahme in derselben EÜR-Zeile: Eine aufgehobene Zahlung ist keine echte Finanzamtserstattung und umgekehrt.
  // Amtliche Anleitung EÜR 2025, Zeilen 18 und 58: https://www.elster.de/eportal/helpGlobal?themaGlobal=help_euer_ufa_77_2025
  dazu(
    summe,
    euerAusZeilen(
      kr,
      umkehr ? umgekehrt(eigene) : eigene,
      herkunft,
      leereEuerAusJournal(l.mitKonten),
      kleinunternehmer,
      l.nachKontoart && b.sourceType === "import",
      l.mitKostenstellen && !hatOffenenPosten && !ziel?.documentId && !ziel?.invoiceId && !importAnteil,
    ),
    umkehr ? -1 : 1,
  );
  if (importAnteil) {
    euerAusZeilen(
      importAnteil.kontenrahmen,
      alsZeilen(importAnteil.zeilen, importAnteil.anteil, importAnteil.kosten),
      herkunft,
      summe,
      kleinunternehmer,
      l.nachKontoart,
      importAnteil.kosten !== undefined,
    );
    return summe;
  }
  if (!hatOffenenPosten || ausgeglichen === 0) return summe;
  const typ = ziel?.invoiceId ? "invoice" : ziel?.documentId ? "document" : null;
  const zielId = ziel?.invoiceId ?? ziel?.documentId;
  if (!typ || !zielId) return summe;
  const u = await ursprungVon(l, typ, zielId, kr, b.sourceType === "belegzahlung");
  if (u.hinweis) return mitHinweis(summe, u, typ === "invoice" ? "sonstigeEinnahmen" : "sonstigeAusgaben");
  // Storniert: nichts mehr offen, Zahlung und Gegenbuchung heben sich auf
  if (u.gesamt === 0) return summe;
  if (typ === "document") {
    dazu(summe, kostenDesZahlungsereignisses(u, b.sourceId, beitragZurBelegzahlung(u, l.year, ausgeglichen, b.sourceId, kleinunternehmer, l.mitKonten)));
    return summe;
  }
  const anteil = u.anteile?.get(b.id);
  const kosten = u.kosten?.get(b.id);
  const zeilen = anteil ? alsZeilen(u.zeilen, anteil, kosten) : zahlungsAnteil(u.kontenrahmen, u.zeilen, u.gesamt, -ausgeglichen);
  euerAusZeilen(u.kontenrahmen, zeilen, u.herkunft, summe, kleinunternehmer && !l.regelVorWechsel.has(zielId), false, kosten !== undefined);
  return summe;
}
