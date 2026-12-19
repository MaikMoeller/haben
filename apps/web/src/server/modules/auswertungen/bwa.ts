import {
  FORM01,
  FORM43,
  abweichung,
  anteil,
  euerZeileLabel,
  euerZeilenKonto,
  form43,
  form43Anteile,
  heutigesKonto,
  imZeitraum,
  jahreVon,
  type WirtschaftsjahrEinstellung,
  kennzahlen,
  kontenblattKonto,
  zerlegeAbweichung,
  type BasisPoints,
  type BwaEuerPosten,
  type BwaForm,
  type BwaKennzahl,
  type Cents,
  type Form01Summe,
  type Form01Werte,
  type Form01Zeile,
  type Form43Anteil,
  type Form43Summe,
  type Form43Werte,
  type Form43Zeile,
  type Kontenrahmen,
  type Vergleich,
  type Warum,
  type WarumPosten,
  type UnvollstaendigHinweis,
  type Zeitraum,
  addDays,
  afaAnteiligIn,
  kontenNurBis,
  mitAnlagenverzeichnis,
  unvollstaendig,
  type AfaVerteilung,
  type BwaAnlagenJahr,
} from "@haben/core";
import { inArray, sql } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { anlagenFuerBwa, fahrzeugeFuerBwa } from "../buchhaltung/index.ts";
import { loadCompany, wirtschaftsjahrEinstellung } from "../stammdaten/index.ts";
import { kontoAbdeckung, offeneVorgaenge } from "../vollstaendigkeit/index.ts";
import { today } from "../../today.ts";
import { euerAusJournal } from "./euer-journal.ts";
import { bloecke, type EuerBeitraege } from "./euer-journal-buchungen.ts";
import { afaJeAnlage, anlagenText } from "./bwa-afa-vorgaenge.ts";
import { form01Werte } from "./bwa-form01.ts";
import { bwaGewinnermittlung } from "./bwa-gewinnermittlung.ts";

/*
 * BWA (#1380): rechnet aus denselben Beträgen wie die EÜR aus dem Journal (euerAusJournal), je Buchung mit Datum, und ordnet
 * sie nach dem Aufbau der DATEV-Auswertungen (packages/core/src/bwa.ts). Bucht nichts. Einzelunternehmen bekommen die
 * Einnahmen-Ausgaben-BWA (Form 43) nach Zufluss und Abfluss, GmbH und UG die Kurzfristige Erfolgsrechnung (Form 01)
 * periodengerecht aus den Salden der Konten (bwa-form01.ts). Die AfA steht in beiden monatlich anteilig aus dem
 * Anlagenverzeichnis, vor und nach dem Buchen (#1635, packages/core/src/bwa-afa.ts).
 */

export interface BwaZeileWerte {
  key: Form43Zeile | Form43Summe | Form01Zeile | Form01Summe;
  label: string;
  art: "zeile" | "summe" | "ergebnis";
  betrag: Cents;
  kumuliert: Cents;
  vergleich: Cents | null;
  vergleichKumuliert: Cents | null;
  abweichung: { betrag: Cents; prozent: BasisPoints | null } | null;
  /** Anteil an der Bezugsgröße (#1635), etwa Kosten in % der Summe der Kosten; null ohne Anteil */
  anteil: BasisPoints | null;
  anteilKumuliert: BasisPoints | null;
}

/** Kennzahlen je Spalte (#1635); ohne Vergleich null */
export interface BwaKennzahlen {
  zeitraum: BwaKennzahl[];
  kumuliert: BwaKennzahl[];
  vergleich: BwaKennzahl[] | null;
  vergleichKumuliert: BwaKennzahl[] | null;
}

export interface BwaBericht {
  /** GmbH und UG bilanzieren: Form 01 periodengerecht statt Form 43 nach Zufluss und Abfluss */
  kapitalgesellschaft: boolean;
  zeitraum: Zeitraum;
  kumuliert: Zeitraum;
  vergleich: Zeitraum | null;
  /** Kumulierter Vergleich nur mit dem Vorjahr; „seit Jahresbeginn“ der Vorperiode wäre ein anderes Jahr */
  vergleichKumuliert: Zeitraum | null;
  vergleichHinweis: string | null;
  zeilen: BwaZeileWerte[];
  kennzahlen: BwaKennzahlen;
  /** Abschreibungen stehen anteilig aus dem Anlagenverzeichnis in einer der Spalten (#1635): Die Seite weist darauf hin */
  afaAnteilig: boolean;
  /** Was im Zeitraum noch offen ist (#1635), Stand heute; die kumulierte Spalte und der Vergleich bleiben außen vor */
  unvollstaendig: { stand: string; hinweise: UnvollstaendigHinweis[] };
}

/** Die Wirkung aller Buchungen der Jahre in der EÜR, je Buchung mit Datum und Ausgleich */
async function euerPosten(jahre: readonly number[], q: Db | Tx): Promise<BwaEuerPosten[]> {
  const posten: BwaEuerPosten[] = [];
  const sammeln: EuerBeitraege = (b, beitrag) => {
    const nichtAbziehbar = beitrag.bewirtungNichtAbziehbar + beitrag.geschenkeNichtAbziehbar + beitrag.gewerbesteuerNichtAbziehbar;
    if (Object.keys(beitrag.zeilen).length === 0 && nichtAbziehbar === 0) return;
    posten.push({
      datum: b.date,
      kontenrahmen: b.kontenrahmen,
      zeilen: beitrag.zeilen,
      bewirtungNichtAbziehbar: beitrag.bewirtungNichtAbziehbar,
      geschenkeNichtAbziehbar: beitrag.geschenkeNichtAbziehbar,
      gewerbesteuerNichtAbziehbar: beitrag.gewerbesteuerNichtAbziehbar,
      ...(beitrag.konten?.length ? { konten: beitrag.konten } : {}),
      quelle: {
        buchungId: b.id,
        sourceType: b.sourceType,
        sourceId: b.sourceId,
        rechnungId: b.invoiceId ?? (b.sourceType === "invoice" ? b.sourceId : null),
        belegId: b.documentId ?? (b.sourceType === "document" ? b.sourceId : null),
        konto: kontenblattKonto(b.kontenrahmen, b.zeilen, b.sourceType),
        buchungsdatum: b.buchungsdatum ?? b.date,
      },
    });
  };
  for (const jahr of jahre) await euerAusJournal(jahr, q, false, sammeln);
  return posten;
}

/** Alle Wirtschaftsjahre, die einer der Zeiträume berührt */
const jahreAus = (zeitraeume: readonly (Zeitraum | null)[], einstellung: WirtschaftsjahrEinstellung) =>
  [...new Set(zeitraeume.flatMap((z) => (z ? jahreVon(z, einstellung) : [])))].sort();

/** Die Anteile an den Zeilen der Form 43 in allen Jahren, die einer der Zeiträume berührt, die AfA anteilig */
async function anteile(zeitraeume: readonly (Zeitraum | null)[], q: Db | Tx, anlagen?: BwaAnlagenJahr[]): Promise<Form43Anteil[]> {
  const company = await loadCompany(q);
  const { kontenrahmen } = company;
  const jahre = jahreAus(zeitraeume, wirtschaftsjahrEinstellung(company));
  const posten = mitAnlagenverzeichnis(await euerPosten(jahre, q), anlagen ?? (await anlagenFuerBwa(jahre, q)), kontenrahmen, await fahrzeugeFuerBwa(jahre, q));
  return posten.flatMap(form43Anteile);
}

/** Die Zeilen einer Form mit den Beträgen und Anteilen je Spalte und ihre Kennzahlen; ohne Vergleich null */
function zeilenWerte(
  form: BwaForm,
  [werte, werteKum, werteVgl, werteVglKum]: readonly (Form43Werte | Form01Werte | null)[],
): { zeilen: BwaZeileWerte[]; kennzahlen: BwaKennzahlen } {
  const spalte = (x: Form43Werte | Form01Werte | null | undefined, key: string) => (x ? (x as Readonly<Record<string, Cents>>)[key]! : null);
  const definitionen: readonly { key: string; label: string; art: BwaZeileWerte["art"] }[] = form === "form01" ? FORM01 : FORM43;
  const kennzahlenVon = (x: Form43Werte | Form01Werte | null | undefined) => (x ? kennzahlen(form, x) : null);
  const zeilen = definitionen.map((d) => {
    const betrag = spalte(werte, d.key)!;
    const vergleich = spalte(werteVgl, d.key);
    return {
      key: d.key as BwaZeileWerte["key"],
      label: d.label,
      art: d.art,
      betrag,
      kumuliert: spalte(werteKum, d.key)!,
      vergleich,
      vergleichKumuliert: spalte(werteVglKum, d.key),
      abweichung: vergleich === null ? null : abweichung(betrag, vergleich),
      anteil: anteil(form, werte!, d.key),
      anteilKumuliert: anteil(form, werteKum!, d.key),
    };
  });
  return {
    zeilen,
    kennzahlen: {
      zeitraum: kennzahlenVon(werte)!,
      kumuliert: kennzahlenVon(werteKum)!,
      vergleich: kennzahlenVon(werteVgl),
      vergleichKumuliert: kennzahlenVon(werteVglKum),
    },
  };
}

export async function bwaBericht(zeitraum: Zeitraum, vergleich: Vergleich, q: Db | Tx = db, heute = today()): Promise<BwaBericht> {
  return (await bwaBerichtMitAnteilen(zeitraum, vergleich, q, heute)).bericht;
}

/** Der Bericht und bei Form 43 die Anteile, aus denen er rechnet; der Export bildet daraus den Kontennachweis ohne zweiten Lauf */
export async function bwaBerichtMitAnteilen(
  zeitraum: Zeitraum,
  vergleich: Vergleich,
  q: Db | Tx = db,
  heute = today(),
): Promise<{ bericht: BwaBericht; anteile: Form43Anteil[] | null }> {
  const company = await loadCompany(q);
  const { kapitalgesellschaft, kum, vgl, vglKum, vergleichHinweis } = bwaGewinnermittlung(company, zeitraum, vergleich);
  const zeitraeume = [zeitraum, kum, vgl, vglKum];
  const anlagen = await anlagenFuerBwa(jahreAus(zeitraeume, wirtschaftsjahrEinstellung(company)), q);
  const alle = kapitalgesellschaft ? null : await anteile(zeitraeume, q, anlagen);
  const spalten = alle
    ? zeilenWerte(
        "form43",
        zeitraeume.map((z) => (z ? form43(alle, z) : null)),
      )
    : zeilenWerte("form01", await form01Werte(zeitraeume, q, anlagen));
  const offen = await offeneVorgaenge(zeitraum.von, addDays(zeitraum.bis, 1), q);
  const konten = kontenNurBis(await kontoAbdeckung(q), zeitraum, heute);
  const bericht = {
    kapitalgesellschaft,
    zeitraum,
    kumuliert: kum,
    vergleich: vgl,
    vergleichKumuliert: vglKum,
    vergleichHinweis,
    afaAnteilig: zeitraeume.some((z) => z !== null && afaAnteiligIn(anlagen, z)),
    unvollstaendig: { stand: heute, hinweise: unvollstaendig(offen, konten, kapitalgesellschaft ? "form01" : "form43") },
    ...spalten,
  };
  return { bericht, anteile: alle };
}

export interface BwaVorgang {
  datum: string;
  betrag: Cents;
  /** Die Buchung im Journal; ohne Rechnung und Beleg führt die Seite zu ihr ins Kontenblatt von `konto` (#1635) */
  buchungId: string;
  konto: string | null;
  /** Tag im Journal und Kontenblatt; anders als `datum` bei einer USt-Vorauszahlung, die im Vorjahr zählt */
  buchungsdatum: string;
  sourceType: string;
  sourceId: string;
  rechnungId: string | null;
  belegId: string | null;
  /** Rechnungsnummer und Kunde bzw. Lieferant und Belegnummer, bei einer Anlage ihr Name; sonst leer */
  text: string;
  /** Aus dem Anlagenverzeichnis (#1635); `ausPlan` ohne eigene Buchung, etwa ein Monatsanteil der AfA */
  anlage: { id: string; name: string; ausPlan: boolean; verteilung?: AfaVerteilung; fahrzeug?: true } | null;
  /** Mehrere Monatsanteile einer Anlage in einer Zeile (bwa-afa-vorgaenge.ts): vom Ersten des ersten Monats bis zum letzten Anteil */
  monate?: Zeitraum;
}

export interface BwaGruppe {
  /** Zeile der EÜR mit ihrem Konto (bei Kategorien und Pauschalen) */
  euerZeile: string;
  label: string;
  konto: string | null;
  betrag: Cents;
  vorgaenge: BwaVorgang[];
}

/**
 * Das Konto in der Überschrift einer Gruppe: das der EÜR-Zeile. Stehen ihre Buchungen alle auf demselben früheren Konto
 * dieser Zeile (kontenaenderungen.ts), etwa Homeoffice-Pauschalen für 2024, dann dieses: Dort führt das Kontenblatt sie.
 * Mit zwei Konten in einem Jahr bleibt es beim heutigen; jede Zeile verlinkt ihr eigenes.
 */
function gruppenKonto(kontenrahmen: Kontenrahmen, gruppe: BwaGruppe): string | null {
  const konten = new Set(gruppe.vorgaenge.flatMap((v) => (v.konto && heutigesKonto(kontenrahmen, v.konto, v.sourceType) === gruppe.konto ? [v.konto] : [])));
  return konten.size === 1 ? [...konten][0]! : gruppe.konto;
}

/** Was in einer Zeile der Form 43 im Zeitraum steht: je Zeile der EÜR die Buchungen, mit Rechnung bzw. Beleg */
export async function bwaZeileDetails(zeitraum: Zeitraum, zeile: Form43Zeile, q: Db | Tx = db): Promise<BwaGruppe[]> {
  const treffer = (await anteile([zeitraum], q)).filter((a) => a.zeile === zeile && imZeitraum(zeitraum, a.datum));
  const angaben = await quellenAngaben(treffer, q);
  const gruppen = new Map<string, BwaGruppe>();
  const rahmen = new Map<BwaGruppe, Kontenrahmen>();
  for (const a of treffer) {
    const gruppe: BwaGruppe = gruppen.get(a.euerZeile) ?? {
      euerZeile: a.euerZeile,
      label: euerZeileLabel(a.euerZeile),
      konto: a.euerZeile === "nichtAbziehbar" ? null : euerZeilenKonto(a.kontenrahmen, a.euerZeile),
      betrag: 0,
      vorgaenge: [],
    };
    gruppe.betrag += a.betrag;
    const { buchungId, konto, buchungsdatum, sourceType, sourceId, rechnungId, belegId, anlage = null } = a.quelle;
    gruppe.vorgaenge.push({
      datum: a.datum,
      betrag: a.betrag,
      buchungId,
      konto,
      buchungsdatum,
      sourceType,
      sourceId,
      rechnungId,
      belegId,
      text: angabeZu(angaben, a.quelle)?.text ?? (anlage ? anlagenText(anlage) : ""),
      anlage,
    });
    gruppen.set(a.euerZeile, gruppe);
    rahmen.set(gruppe, a.kontenrahmen);
  }
  const ergebnis = [...gruppen.values()].sort((a, b) => Math.abs(b.betrag) - Math.abs(a.betrag));
  for (const g of ergebnis) {
    g.vorgaenge = afaJeAnlage(g.vorgaenge, zeitraum).sort((a, b) => a.datum.localeCompare(b.datum) || a.betrag - b.betrag);
    g.konto = gruppenKonto(rahmen.get(g)!, g);
  }
  return ergebnis;
}

/** Was Haben zu einer Rechnung bzw. einem Beleg anzeigt: der Text des Vorgangs und der Kontakt */
interface QuellenAngabe {
  /** Rechnungsnummer und Kunde bzw. Lieferant und Belegnummer */
  text: string;
  kontakt: WarumPosten["kontakt"];
}

/**
 * Text und Kontakt je Rechnung bzw. Beleg, gesammelt in Blöcken geladen. Kunde einer Rechnung ist der Name auf der Rechnung,
 * sonst der des Kontakts; Lieferant eines Belegs der verknüpfte Kontakt, sonst der Name am Beleg ohne Kontakt. Ein aus
 * Lexware Office übernommener Vorgang ohne Kontakt gehört über den archivierten Beleg zum Kontakt (wie auf der Kontaktseite,
 * belege/lieferant-belege.ts). Namen und USt-IdNr. von Vorgang und Kontakt fassen in „Warum?“ denselben Lieferanten bzw.
 * Kunden zusammen (lieferantGruppen, #1514).
 */
async function quellenAngaben(treffer: readonly Form43Anteil[], q: Db | Tx): Promise<Map<string, QuellenAngabe>> {
  const angaben = new Map<string, QuellenAngabe>();
  const rechnungen = [...new Set(treffer.flatMap((a) => (a.quelle.rechnungId ? [a.quelle.rechnungId] : [])))];
  const belege = [...new Set(treffer.flatMap((a) => (a.quelle.belegId ? [a.quelle.belegId] : [])))];
  const i = schema.invoices;
  const c = schema.contacts;
  const v = schema.lexofficeVouchers;
  const kontakt = { kontaktName: c.name, kontaktUstId: c.ustId };
  for (const block of bloecke(rechnungen))
    for (const r of await q
      .select({
        id: i.id,
        nummer: i.number,
        kontaktId: sql<string | null>`coalesce(${i.contactId}, ${v.contactId})`,
        kunde: sql<string | null>`coalesce(nullif(${i.buyer} ->> 'name', ''), ${c.name})`,
        ustId: sql<string | null>`${i.buyer} ->> 'ustId'`,
        ...kontakt,
      })
      .from(i)
      .leftJoin(v, sql`${v.id} = ${i.lexofficeVoucherId}`)
      .leftJoin(c, sql`${c.id} = coalesce(${i.contactId}, ${v.contactId})`)
      .where(inArray(i.id, block)))
      angaben.set(r.id, {
        text: [r.nummer ?? "Entwurf", r.kunde].filter(Boolean).join(" · "),
        kontakt: { id: r.kontaktId, name: r.kunde ?? "", namen: [r.kontaktName ?? ""], ustIds: [r.ustId ?? "", r.kontaktUstId ?? ""] },
      });
  const d = schema.documents;
  for (const block of bloecke(belege))
    for (const r of await q
      .select({
        id: d.id,
        lieferant: d.supplierName,
        nummer: d.invoiceNumber,
        datei: d.filename,
        ustId: d.supplierUstId,
        kontaktId: sql<string | null>`coalesce(${d.supplierContactId}, ${v.contactId})`,
        ...kontakt,
      })
      .from(d)
      .leftJoin(v, sql`${v.id} = ${d.lexofficeVoucherId}`)
      .leftJoin(c, sql`${c.id} = coalesce(${d.supplierContactId}, ${v.contactId})`)
      .where(inArray(d.id, block)))
      angaben.set(r.id, {
        text: [r.lieferant || r.datei, r.nummer].filter(Boolean).join(" · "),
        kontakt: {
          id: r.kontaktId,
          name: (r.kontaktId && r.kontaktName) || r.lieferant,
          namen: [r.lieferant],
          ustIds: [r.ustId, r.kontaktUstId ?? ""],
        },
      });
  return angaben;
}

const angabeZu = (angaben: ReadonlyMap<string, QuellenAngabe>, { rechnungId, belegId }: Form43Anteil["quelle"]) =>
  (rechnungId ? angaben.get(rechnungId) : undefined) ?? (belegId ? angaben.get(belegId) : undefined);

/**
 * „Warum?“ (#1380): die Abweichung einer Zeile der Form 43 zum Vergleichszeitraum nach Kontakt bzw. Anlage, die fünf größten einzeln.
 * Ein Vorgang ist eine Buchung; ihre Anteile aus mehreren Zeilen der EÜR (etwa zwei Steuersätze) zählen zusammen. Ohne
 * Vergleich und für GmbH und UG (ihre Form 01 rechnet aus Salden, nicht je Vorgang) null.
 */
export async function bwaWarum(zeitraum: Zeitraum, vergleich: Vergleich, zeile: Form43Zeile, q: Db | Tx = db): Promise<Warum | null> {
  const { vgl, kapitalgesellschaft } = bwaGewinnermittlung(await loadCompany(q), zeitraum, vergleich);
  if (!vgl || kapitalgesellschaft) return null;
  const treffer = (await anteile([zeitraum, vgl], q)).filter((a) => a.zeile === zeile && (imZeitraum(zeitraum, a.datum) || imZeitraum(vgl, a.datum)));
  const angaben = await quellenAngaben(treffer, q);
  const jeBuchung = new Map<string, WarumPosten>();
  for (const a of treffer) {
    // Ein Monatsanteil der AfA hat keine Buchung: Er zählt je Anlage und Tag (#1635)
    const { buchungId, rechnungId, belegId, sourceId, anlage } = a.quelle;
    const schluessel = `${buchungId}|${rechnungId}|${belegId}|${sourceId}|${a.datum}`;
    const kontakt = anlage
      ? { id: null, name: anlage.name, ...(anlage.fahrzeug ? { fahrzeugId: anlage.id } : { anlageId: anlage.id }) }
      : (angabeZu(angaben, a.quelle)?.kontakt ?? { id: null, name: "" });
    const p = jeBuchung.get(schluessel) ?? { datum: a.datum, betrag: 0, kontakt };
    p.betrag += a.betrag;
    jeBuchung.set(schluessel, p);
  }
  return zerlegeAbweichung([...jeBuchung.values()], zeitraum, vgl, { hoechstens: 5 });
}
