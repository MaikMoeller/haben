import {
  abziehbarerAnteil,
  abziehbareSteuer,
  addDays,
  aehnlicherBetrag,
  computeInvoiceTotals,
  darlehensZinsen,
  dauerbelegFaellig,
  dauerbelegPositionen,
  dauerbelegSummen,
  EXPENSE_CATEGORIES,
  gespeicherterAnteil,
  imZeitraum,
  invoicePosting,
  invoiceRecurrenceDueDate,
  invoiceRecurrenceSchedule,
  jeSchluessel,
  kostenartOf,
  leistungsdatum,
  lieferantGruppen,
  recurrenceParts,
  vorlagenTermine,
  type Cents,
  type ExpenseCategory,
  type Kontenrahmen,
  type InvoiceTotals,
  type TaxTreatment,
  type PlanIst,
  type PlanKostenart,
  type PlanQuelle,
  type PlanQuellePosten,
  type Zeitraum,
} from "@haben/core";
import { and, asc, between, eq, inArray, isNotNull, isNull, not, notInArray, or, sql } from "drizzle-orm";
import { documentNotCancelled } from "../../db/document-cancelled.ts";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { darlehenZahlungen } from "../bank/index.ts";
import { positionenJeBeleg } from "../belege/index.ts";
import { invoiceTotalsById } from "../rechnungen/index.ts";
import { kleinunternehmerHistory, type Company } from "../stammdaten/index.ts";
import type { QuellenAngabe } from "./bwa-angaben.ts";
import { bloecke } from "./euer-journal-buchungen.ts";

/*
 * Was Haben für das Planjahr schon kennt (#1611): Dauerbelege, wiederkehrende Rechnungen, AfA und Darlehenszinsen, in den
 * Kostenarten und Monaten der BWA. In EÜR-Jahren zählt der Tag der Fälligkeit, in Bilanzjahren der Tag des Belegs bzw. der
 * Leistung. Was davon schon im Ist der Basis steckt, erkennt planVorbelegung über `quelleVon`.
 */

/** Woher ein Istbetrag stammt; die Zuordnung führt zum Darlehen */
export interface IstQuelle {
  rechnungId: string | null;
  belegId: string | null;
  zuordnungId: string | null;
  anlageId: string | null;
}

type IstMitQuelle = Omit<PlanIst, "partner" | "quelle"> & { quelle: IstQuelle };

export interface QuellenVorgaben {
  /** Das Wirtschaftsjahr, das geplant wird, und wie sein Gewinn ermittelt wird */
  jahr: Zeitraum;
  art: "euer" | "bilanz";
  heute: string;
  company: Company;
  /** Istbeträge des Planjahres; für die AfA, die auch ohne Buchung schon in der BWA steht */
  imPlanjahr: readonly IstMitQuelle[];
}

/** Eine Quelle, bevor ihr Geschäftspartner feststeht; `kontakt` nur bei Vorlagen */
type Quelle = Omit<PlanQuelle, "partner"> & { kontakt?: QuellenAngabe["kontakt"] };

export async function bekannteQuellen(v: QuellenVorgaben, q: Db | Tx) {
  const [dauerbelege, wiederkehrende, anlagen, darlehen] = [
    await ausDauerbelegen(v, q),
    await ausVorlagen(v, q),
    await ausAnlagen(v, q),
    await ausDarlehen(v, q),
  ];
  return {
    /** Rechnung oder Beleg hinter einem Istbetrag; Storno und Korrektur gehören zu ihrer Rechnung */
    vorgangVon: ({ rechnungId, belegId }: IstQuelle): string | null => (rechnungId ? wiederkehrende.ersteRechnung(rechnungId) : belegId),
    quellen: [...dauerbelege.quellen, ...wiederkehrende.quellen, ...anlagen, ...darlehen.quellen],
    /** Dauerbeleg, Vorlage, Anlage oder Darlehen hinter einem Istbetrag */
    quelleVon: ({ kostenart, quelle }: Pick<IstMitQuelle, "kostenart" | "quelle">): string | null =>
      dauerbelege.vorlageVon.get(quelle.belegId ?? "") ??
      wiederkehrende.vorlageVon(quelle.rechnungId ?? "") ??
      darlehen.darlehenVon.get(quelle.zuordnungId ?? "") ??
      (kostenart === "abschreibungen" && anlagen.some((a) => a.id === quelle.anlageId) ? quelle.anlageId : null),
  };
}

/** Kostenart eines Erfolgskontos, wie die BWA sie zeigt; null für Bilanzkonten und die Bestandsveränderungen, die niemand plant */
function planKostenart(kontenrahmen: Kontenrahmen, konto: string): PlanKostenart | null {
  const kostenart = kostenartOf(kontenrahmen, konto);
  return kostenart === "bestandsveraenderungen" ? null : kostenart;
}

/** Ein Zeitraum, der alle Termine umfasst, deren Tag noch ins Jahr fallen kann: Zahlungsziel und Leistungszeitraum verschieben ihn */
function weit({ von, bis }: Zeitraum, recurrence: string): Zeitraum {
  const { weeks, months } = recurrenceParts(recurrence);
  const tage = 500 + (weeks ?? 0) * 7 + (months ?? 0) * 31;
  return { von: addDays(von, -tage), bis: addDays(bis, tage) };
}

interface Termin {
  termin: string;
  datum: string;
  /** Beleg bzw. Rechnung zum Termin, wenn schon angelegt */
  vorgang?: string;
}

interface Vorlage {
  nextDate: string;
  recurrence: string;
  anchorDay: number;
  endDate: string | null;
  /** Legt weiter Belege bzw. Rechnungen an; sonst zählen nur die Termine vor dem nächsten */
  aktiv: boolean;
  /** Termine, zu denen es einen Beleg bzw. eine Rechnung gibt, und deren Datum */
  angelegt: readonly Termin[];
  /** Ähnliche Belege desselben Partners von Hand: Sie treten an die Stelle eines gelöschten */
  vonHand?: readonly string[];
}

/**
 * Tage im Planjahr je Termin; `tag` macht aus dem Termin Fälligkeit oder Leistung. `termine` rechnet über das Ende hinaus. Was
 * angelegt ist, gilt mit seinem Datum, auch wenn Rhythmus oder nächster Termin seitdem geändert sind. Dazu kommen die Termine
 * vor dem ersten angelegten und ab dem nächsten. Aus der Lücke dazwischen, etwa einer Pause, zählt nur ein Monat mit einem
 * Beleg von Hand.
 */
function tageImJahr(vorlage: Vorlage, ab: string, jahr: Zeitraum, tag: (termin: string) => string | null) {
  const { endDate, aktiv, nextDate, recurrence, angelegt } = vorlage;
  // Bei Monaten zählt der Monat, wie in dauerbelegPeriode
  const periode = (termin: string) => (recurrenceParts(recurrence).weeks === null ? termin.slice(0, 7) : termin);
  const perioden = new Set(angelegt.map((t) => periode(t.termin)));
  const erste = [...perioden].sort()[0];
  const monateVonHand = new Set(vorlage.vonHand?.map((datum) => datum.slice(0, 7)));
  const imJahr = (termine: readonly Omit<Termin, "datum">[]): Termin[] =>
    termine.flatMap((t) => {
      const datum = tag(t.termin);
      return datum && imZeitraum(jahr, datum) ? [{ ...t, datum }] : [];
    });
  const kommt = (termin: string) => {
    if (perioden.has(periode(termin)) || (endDate !== null && termin > endDate)) return false;
    if (termin >= nextDate) return aktiv;
    return erste === undefined || periode(termin) < erste || monateVonHand.has(termin.slice(0, 7));
  };
  const alle = imJahr(vorlagenTermine(vorlage, ab, weit(jahr, recurrence)).map((termin) => ({ termin })));
  const belegte = imJahr(angelegt.map(({ datum, vorgang }) => ({ termin: datum, vorgang })));
  return { termine: alle.map((t) => t.datum), geltende: [...belegte, ...alle.filter((t) => kommt(t.termin))] };
}

/** Warum im Planjahr nichts kommt: beendet, oder aktiv und ohne Termin darin, etwa alle zwei Jahre */
const warumNichts = (beendet: string | null, geltende: readonly unknown[]) => beendet ?? (geltende.length === 0 ? "Kein Termin im Planjahr" : null);

/** Der früheste bekannte Termin einer Vorlage */
const frueheste = (tage: readonly (string | null | undefined)[], nextDate: string) => tage.reduce<string>((min, t) => (t && t < min ? t : min), nextDate);

interface Teilbetrag {
  kostenart: PlanKostenart | null;
  betrag: Cents;
}

const jeKostenart = (betraege: readonly Teilbetrag[], datum: string): PlanQuellePosten[] =>
  betraege.flatMap(({ kostenart, betrag }) => (kostenart && betrag !== 0 ? [{ kostenart, datum, betrag }] : []));

type Firma = Parameters<typeof abziehbarerAnteil>[0];
type AngelegterBeleg = Pick<typeof schema.documents.$inferSelect, "id" | "status" | "vorsteuerAbzug" | "vorsteuerAnteil" | "privateShare" | "reverseCharge"> & {
  firma: Firma;
};

/** Eine Fremdwährung ohne Kurs hat noch keine Beträge in Euro */
const ohneKurs = ({ waehrung, kurs }: { waehrung: string; kurs: string | null }) => waehrung !== "EUR" && kurs === null;

/**
 * Aufwand schon angelegter Belege nach ihren eigenen Positionen: Preis, Kategorie oder Privatanteil können seitdem von der Vorlage
 * abweichen. Ohne Kategorie und bei einem Privatanteil in Prozent (alte Belege) fehlt der Beleg, dann gilt die Vorlage. Selbst
 * geschuldete Steuer (§ 13b, Erwerb) zahlt man an das Finanzamt: In der EÜR ist sie nie Aufwand des Belegs.
 */
async function aufwandDerBelege(
  belege: readonly AngelegterBeleg[],
  art: "euer" | "bilanz",
  kostenart: (kategorie: ExpenseCategory) => PlanKostenart | null,
  q: Db | Tx,
) {
  const ids = belege.map((b) => b.id);
  const positionen = await positionenJeBeleg(ids, q);
  const a = schema.documentAmounts;
  const saetze = (await Promise.all(bloecke(ids).map((block) => q.select().from(a).where(inArray(a.documentId, block))))).flat();
  const amSatz = new Map(saetze.map((s) => [`${s.documentId}|${s.taxRate}`, s.vorsteuerAnteil]));
  return new Map(
    belege.flatMap((b): [string, Teilbetrag[]][] => {
      const eigene = positionen.get(b.id) ?? [];
      if (eigene.length === 0 || b.privateShare !== 0 || eigene.some((p) => !p.category)) return [];
      const teile = eigene.map((p) => {
        const satz = p.vorsteuerAnteil ?? amSatz.get(`${b.id}|${p.taxRate}`) ?? null;
        const anteil = b.status === "gebucht" ? gespeicherterAnteil(b, satz) : abziehbarerAnteil(b.firma, satz ?? b.vorsteuerAnteil);
        const steuer = b.reverseCharge && art === "euer" ? 0 : p.tax - abziehbareSteuer(p.tax, anteil);
        return { kostenart: kostenart(p.category as ExpenseCategory), betrag: p.net + steuer };
      });
      return [[b.id, teile]];
    }),
  );
}

/**
 * Aufwand eines Dauerbelegs je Termin nach Kostenart: Netto und die nicht abziehbare Steuer jeder Position, wie der Beleg bucht.
 * Entnahme und Einfuhrumsatzsteuer haben keine Kostenart; ein eigenes Konto zählt bei seiner Kategorie, die an der Position steht.
 * Ein schon angelegter Beleg zählt mit seinen eigenen Beträgen, ein stornierter mit denen des neu erfassten. Ohne den und für die
 * übrigen Termine gilt die Vorlage.
 */
async function ausDauerbelegen({ jahr, art, company }: QuellenVorgaben, q: Db | Tx) {
  const { recurringDocuments: r, documents: d } = schema;
  const vorlagen = await q.select().from(r).orderBy(asc(r.name), asc(r.id));
  const belege = await q
    .select({
      ...{ id: d.id, ersetzt: d.replacesDocumentId, vorlage: d.recurringDocumentId, termin: d.recurringPeriod, datum: d.documentDate },
      ...{ status: d.status, vorsteuerAbzug: d.vorsteuerAbzug, vorsteuerAnteil: d.vorsteuerAnteil, privateShare: d.privateShare },
      ...{ reverseCharge: d.reverseCharge, waehrung: d.currency, kurs: d.exchangeRate, storniert: sql<boolean>`${not(documentNotCancelled())}` },
    })
    .from(d)
    .where(or(isNotNull(d.recurringDocumentId), isNotNull(d.replacesDocumentId)));
  const vonHand = await q
    .select({ kontakt: d.supplierContactId, name: d.supplierName, ustId: d.supplierUstId, datum: d.documentDate, brutto: d.gross })
    .from(d)
    .where(and(isNull(d.recurringDocumentId), between(d.documentDate, jahr.von, jahr.bis)));
  // Erst die Vorlagen, dann die Belege von Hand
  const lieferanten = lieferantGruppen([
    ...vorlagen.map((v) => ({ kontaktId: v.supplierContactId, ustIds: [v.supplierUstId], namen: [v.supplierName] })),
    ...vonHand.map((b) => ({ kontaktId: b.kontakt, ustIds: [b.ustId], namen: [b.name] })),
  ]);
  const kleinunternehmer = await kleinunternehmerHistory(q);
  const kostenart = (kategorie: ExpenseCategory) =>
    // Sofort abgeschriebene Hardware steht in der BWA der EÜR bei den Abschreibungen (form43Zeile)
    art === "euer" && kategorie === "hardware"
      ? ("abschreibungen" as const)
      : planKostenart(company.kontenrahmen, EXPENSE_CATEGORIES[kategorie][company.kontenrahmen]);
  const firma = (tag: string) => ({ kleinunternehmer: kleinunternehmer(tag), ohneVorsteuerabzug: company.ohneVorsteuerabzug });
  const fenster = new Map(vorlagen.map((v) => [v.id, weit(jahr, v.recurrence)]));
  const ersatz = new Map(belege.map((b) => [b.ersetzt, b]));
  const geltend = (b: (typeof belege)[number] | undefined): typeof b => (b?.storniert ? geltend(ersatz.get(b.id)) : b);
  const imFenster = belege.filter((b) => b.vorlage && b.datum && imZeitraum(fenster.get(b.vorlage)!, b.datum));
  const geltender = new Map(imFenster.map((b) => [b.id, geltend(b)]));
  const amBeleg = await aufwandDerBelege(
    [...geltender.values()].flatMap((b) => (b?.datum && !ohneKurs(b) ? [{ ...b, firma: firma(b.datum) }] : [])),
    art,
    kostenart,
    q,
  );

  const quellen = vorlagen.map((v, nr): Quelle => {
    const eigene = belege.filter((b) => b.vorlage === v.id);
    const ab = frueheste([v.startDate, ...eigene.map((b) => b.datum)], v.nextDate);
    const faellig = (termin: string) => (art === "euer" && v.payment === "bank" ? dauerbelegFaellig(termin, v.dueDays) : termin);
    const vorlage: Vorlage = {
      ...v,
      aktiv: v.status === "aktiv",
      angelegt: eigene.map((b) => ({ termin: b.termin!, datum: b.datum ?? b.termin!, vorgang: b.id })),
      vonHand: vonHand.flatMap((b, i) =>
        lieferanten[vorlagen.length + i] === lieferanten[nr] && aehnlicherBetrag(b.brutto, dauerbelegSummen(v.amounts).gross) ? [b.datum!] : [],
      ),
    };
    const { termine, geltende } = tageImJahr(vorlage, ab, jahr, faellig);
    const aufwand = (termin: string) => {
      const mitVorsteuer = v.taxShown || v.kleinbetrag;
      const anteil = mitVorsteuer ? abziehbarerAnteil(firma(termin), null) : 0;
      return dauerbelegPositionen(v).map((p) => ({ kostenart: kostenart(p.category), betrag: p.net + p.tax - abziehbareSteuer(p.tax, anteil) }));
    };
    const beendet = v.status !== "aktiv" || (v.endDate !== null && v.endDate < jahr.von);
    return {
      ...{ herkunft: "dauerbeleg", id: v.id, bezeichnung: v.name, termine },
      posten: geltende.flatMap(({ termin, datum, vorgang }) => jeKostenart(amBeleg.get(geltender.get(vorgang ?? "")?.id ?? "") ?? aufwand(termin), datum)),
      ende: warumNichts(beendet ? `Dauerbeleg ${v.status === "pausiert" ? "pausiert" : "beendet"}` : null, geltende),
      kontakt: { id: v.supplierContactId, name: v.supplierName, ustIds: [v.supplierUstId] },
    };
  });
  return { quellen, vorlageVon: new Map(belege.flatMap((b): [string, string][] => (b.vorlage ? [[b.id, b.vorlage]] : []))) };
}

/** Erlöse der wiederkehrenden Rechnungen je Termin, auf den Konten, auf die ihre Rechnung bucht; eine angelegte zählt mit ihren Beträgen nach Korrektur */
async function ausVorlagen({ jahr, art, company }: QuellenVorgaben, q: Db | Tx) {
  const { recurringInvoices: r, invoices: i, contacts: c } = schema;
  const vorlagen = await q.select({ v: r, kunde: c.name }).from(r).innerJoin(c, eq(c.id, r.contactId)).orderBy(asc(r.name), asc(r.id));
  const rechnungen = await q
    .select({
      id: i.id,
      vorlage: i.recurringId,
      termin: i.recurringDate,
      korrigiert: i.correctsId,
      ersetzt: i.replacesInvoiceId,
      behandlung: i.taxTreatment,
      status: i.status,
      waehrung: i.currency,
      kurs: i.exchangeRate,
    })
    .from(i)
    .where(or(isNotNull(i.recurringId), isNotNull(i.correctsId), isNotNull(i.replacesInvoiceId)));
  const jeId = new Map(rechnungen.map((x) => [x.id, x]));
  // Storno und Korrektur gehören zu ihrer Rechnung, auch das Storno einer Korrektur
  const ersteRechnung = (id: string): string => {
    const korrigiert = jeId.get(id)?.korrigiert;
    return korrigiert ? ersteRechnung(korrigiert) : id;
  };
  const ersatz = new Map(rechnungen.flatMap((x): [string, string][] => (x.ersetzt && x.status === "final" ? [[x.ersetzt, x.id]] : [])));
  const mitErsatz = (id: string | undefined): string[] => (id ? [id, ...mitErsatz(ersatz.get(id))] : []);
  const fenster = new Map(vorlagen.map(({ v }) => [v.id, weit(jahr, v.recurrence)]));
  const imFenster = new Set(rechnungen.flatMap((x) => (x.vorlage && x.termin && imZeitraum(fenster.get(x.vorlage)!, x.termin) ? mitErsatz(x.id) : [])));
  // Die Rechnung mit ihren festgeschriebenen Korrekturen
  const angelegte = rechnungen.filter((x) => imFenster.has(ersteRechnung(x.id)) && (x.korrigiert === null || x.status === "final"));
  const summen = await invoiceTotalsById(
    angelegte.map((x) => x.id),
    q,
  );
  // Nur die Erfolgskonten zählen, deshalb ist die Versteuerung gleich
  const erloese = (totals: InvoiceTotals, behandlung: TaxTreatment): Teilbetrag[] =>
    invoicePosting(totals, company.kontenrahmen, "soll", behandlung).map((zeile) => ({
      kostenart: planKostenart(company.kontenrahmen, zeile.account),
      betrag: zeile.credit - zeile.debit,
    }));
  const anRechnung = new Map(
    [...jeSchluessel(angelegte, (x) => ersteRechnung(x.id))].flatMap(([id, kette]): [string, Teilbetrag[]][] => {
      const teile = kette.flatMap((x) => erloese(summen.get(x.id)!, x.behandlung));
      // Ganz storniert zählt die Rechnung, die sie ersetzt, sonst die Vorlage
      return kette.some(ohneKurs) || (kette.length > 1 && kette.reduce((s, x) => s + summen.get(x.id)!.gross, 0) === 0) ? [] : [[id, teile]];
    }),
  );

  const quellen = vorlagen.map(({ v, kunde }): Quelle => {
    // Ein Storno hat keinen eigenen Termin
    const angelegt = rechnungen.flatMap((x) => (x.vorlage === v.id && x.termin ? [{ termin: x.termin, datum: x.termin, vorgang: x.id }] : []));
    const ab = frueheste(
      angelegt.map((t) => t.termin),
      v.nextDate,
    );
    const tag = (termin: string) => {
      if (art === "euer") return invoiceRecurrenceDueDate(termin, v.paymentTermDays, company.bundesland);
      const leistung = invoiceRecurrenceSchedule(termin, v.recurrence, v.servicePeriod, v.anchorDay)?.period;
      return leistungsdatum({ belegdatum: termin, leistungVon: leistung?.from, leistungBis: leistung?.to });
    };
    const { termine, geltende } = tageImJahr({ ...v, aktiv: v.active, angelegt }, ab, jahr, tag);
    const lautVorlage = erloese(computeInvoiceTotals(v.lines, v.priceMode), v.taxTreatment);
    return {
      ...{ herkunft: "wiederkehrend", id: v.id, bezeichnung: v.name, termine },
      posten: geltende.flatMap(({ datum, vorgang }) =>
        jeKostenart(anRechnung.get(mitErsatz(vorgang).find((id) => anRechnung.has(id)) ?? "") ?? lautVorlage, datum),
      ),
      ende: warumNichts(!v.active || (v.endDate !== null && v.endDate < jahr.von) ? "Wiederkehrende Rechnung beendet oder pausiert" : null, geltende),
      kontakt: { id: v.contactId, name: kunde },
    };
  });
  return { quellen, ersteRechnung, vorlageVon: (id: string) => jeId.get(ersteRechnung(id))?.vorlage };
}

/**
 * AfA je Anlage, wie die BWA sie im Planjahr zeigt. Was im Jahr der Anschaffung ganz abgeschrieben wird (GWG, Computer und
 * Software), kommt jedes Jahr neu und bleibt deshalb beim Vorjahr.
 */
async function ausAnlagen({ jahr, imPlanjahr }: QuellenVorgaben, q: Db | Tx): Promise<Quelle[]> {
  const a = schema.assets;
  const anlagen = await q
    .select({ id: a.id, name: a.name })
    .from(a)
    .where(notInArray(a.method, ["gwg", "digital"]))
    .orderBy(asc(a.acquisitionDate), asc(a.name), asc(a.id));
  return anlagen.map(({ id, name }) => ({
    ...{ herkunft: "afa", id, bezeichnung: name, termine: [], ende: "Anlage abgeschrieben oder ausgeschieden" },
    posten: imPlanjahr
      .filter((i) => i.kostenart === "abschreibungen" && i.quelle.anlageId === id && imZeitraum(jahr, i.datum))
      .map(({ kostenart, datum, betrag }) => ({ kostenart, datum, betrag })),
  }));
}

/** Zinsen je Darlehen, fortgeschrieben wie in der Liquiditätsvorschau; Gebühren bleiben beim Vorjahr */
async function ausDarlehen({ jahr, heute, company }: QuellenVorgaben, q: Db | Tx) {
  const z = schema.allocations;
  const zuordnungen = await q
    .select({ id: z.id, darlehen: z.loanId })
    .from(z)
    .where(and(isNotNull(z.loanId), eq(z.loanPart, "zins")));
  const quellen = (await darlehenZahlungen(q)).map((darlehen): Quelle => {
    const { posten, getilgt } = darlehensZinsen({ darlehen, heute, jahr, bundesland: company.bundesland });
    return {
      ...{ herkunft: "darlehen", id: darlehen.id, bezeichnung: darlehen.name, termine: [], ende: getilgt ? "Darlehen getilgt" : null },
      posten: posten.map((p) => ({ kostenart: "zinsaufwand", ...p })),
    };
  });
  return { quellen, darlehenVon: new Map(zuordnungen.map((x) => [x.id, x.darlehen!])) };
}
