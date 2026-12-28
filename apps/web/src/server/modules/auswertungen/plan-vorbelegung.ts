import {
  bekannteIbans,
  gewinnermittlungImZeitraum,
  jahreVon,
  jeSchluessel,
  kostenartOf,
  lieferantGruppen,
  form01Betrag,
  form01KostenartZeile,
  form01Zeile,
  planBasis,
  planKostenartForm43,
  planMonate,
  planVorbelegung,
  resolveOwnAccount,
  wirtschaftsjahr,
  addDays,
  compactIban,
  imZeitraum,
  type Kontenrahmen,
  type PlanIst,
  type PlanPartner,
  type PlanQuellePosten,
  type PlanVorgaben,
  type PlanZeile,
  type Zeitraum,
} from "@haben/core";
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { today } from "../../today.ts";
import { anlagenFuerBwa } from "../buchhaltung/index.ts";
import { loadOwnAccountParents } from "../eigene-konten/index.ts";
import { loadCompany, wirtschaftsjahrEinstellung, type Company } from "../stammdaten/index.ts";
import { quellenAngaben, type QuellenAngabe } from "./bwa-angaben.ts";
import { anlagenSalden, buchungenDerForm01 } from "./bwa-form01.ts";
import { anteile } from "./bwa.ts";
import { bloecke } from "./euer-journal-buchungen.ts";
import { bekannteQuellen, type IstQuelle } from "./plan-quellen.ts";
import { planbareJahre, PlanError } from "./plan-speicher.ts";

/*
 * Vorbelegung eines Plans aus dem Ist (#1611): dieselben Beträge wie in der BWA, je Buchung mit Geschäftspartner. In
 * EÜR-Jahren nach Zufluss und Abfluss, in Bilanzjahren periodengerecht. Dauerbelege, wiederkehrende Rechnungen, AfA und
 * Darlehenszinsen des Planjahres kommen aus plan-quellen.ts. Rechnet nur; gespeichert wird mit planAnlegen.
 */

export interface PlanVorschlag {
  /** Zeitraum der Istbeträge; null ohne vollen Monat, dann ist der Plan leer */
  basis: (Zeitraum & { art: "vorjahr" | "letzteMonate" }) | null;
  zeilen: PlanZeile[];
  /** Im Zeitraum der Basis galt ganz oder zum Teil die andere Gewinnermittlung (#418): Beträge stehen womöglich in einem anderen Monat */
  andereGewinnermittlung: boolean;
}

export async function planVorschlagen(
  jahr: number,
  vorgaben: Pick<PlanVorgaben, "verteilung" | "regler" | "reglerJeKostenart">,
  q: Db | Tx = db,
): Promise<PlanVorschlag> {
  const company = await loadCompany(q);
  const heute = today();
  const planjahr = planbareJahre(company, heute).find((w) => w.jahr === jahr);
  if (!planjahr) throw new PlanError("Einen Plan gibt es nur für das letzte, das laufende und das nächste Wirtschaftsjahr.");
  const vorjahr = wirtschaftsjahr(jahr - 1, { ...wirtschaftsjahrEinstellung(company), gruendung: company.foundedOn });
  const basis = planBasis(vorjahr, heute, await beginnDerBuchungen(q));
  if (!basis) return { basis: null, zeilen: [], andereGewinnermittlung: false };
  const teile = teileNachGewinnermittlung(company, basis);
  // Gewechselt wird zum Beginn eines Wirtschaftsjahres: Das Planjahr hat nur einen Teil
  const { art } = teileNachGewinnermittlung(company, planjahr)[0]!;
  const istBetraege = (teil: Zeitraum & { art: Gewinnermittlung }) => (teil.art === "bilanz" ? istForm01 : istForm43)({ von: teil.von, bis: teil.bis }, q);
  const betraege = (await Promise.all(teile.map(istBetraege))).flat();
  const bekannt = await bekannteQuellen(
    { jahr: planjahr, art, heute, company, imPlanjahr: await istBetraege({ von: planjahr.von, bis: planjahr.bis, art }) },
    q,
  );
  // Einmal über alle Teile und die Vorlagen: Wer ohne Kontakt derselbe ist, zeigt erst der Vergleich aller Vorgänge
  const { partner, vorgangVon, schluesselDer } = await partnerJeQuelle(betraege, bekannt.quellen, q);
  const ist = betraege.map(
    ({ quelle, ...i }): PlanIst => ({
      ...i,
      partner: partner(quelle),
      quelle: bekannt.quelleVon({ ...i, quelle }),
      vorgang: bekannt.vorgangVon(quelle) ?? vorgangVon(quelle),
    }),
  );
  const quellen = bekannt.quellen.map((v) => ({ ...v, partner: schluesselDer(v.id) }));
  return {
    basis,
    zeilen: planVorbelegung(ist, { ...vorgaben, basis, jahr: planjahr }, quellen),
    andereGewinnermittlung: teile.some((t) => t.art !== art),
  };
}

/**
 * Tag der ersten Buchung; davor weiß Haben nichts, auch wenn es die Firma schon gab. Saldenvorträge und das
 * Anlagenverzeichnis samt Leasingwagen und Fahrtenbuch zählen nicht: Eröffnung, AfA und Privatnutzung stehen auch vor dem
 * ersten Beleg.
 */
async function beginnDerBuchungen(q: Db | Tx): Promise<string | null> {
  const e = schema.journalEntries;
  const [erste] = await q
    .select({ datum: sql<string | null>`min(${e.date})::text` })
    .from(e)
    .where(notInArray(e.sourceType, ["eroeffnung", "asset", "fahrzeug", "fahrtenbuch"]));
  return erste?.datum ?? null;
}

/** Der Zeitraum, geteilt am Wechsel zwischen EÜR und Bilanz; er liegt immer an einem Monatsanfang */
function teileNachGewinnermittlung(company: Company, zeitraum: Zeitraum): (Zeitraum & { art: Gewinnermittlung })[] {
  const ganz = gewinnermittlungImZeitraum(company, zeitraum.von, zeitraum.bis);
  if (ganz) return [{ von: zeitraum.von, bis: zeitraum.bis, art: ganz }];
  const wechsel = planMonate(zeitraum).find((monat, i) => i > 0 && gewinnermittlungImZeitraum(company, addDays(monat, -1), monat) === null);
  if (!wechsel) throw new Error("Wechsel der Gewinnermittlung nicht am Monatsanfang");
  return [
    ...teileNachGewinnermittlung(company, { von: zeitraum.von, bis: addDays(wechsel, -1) }),
    ...teileNachGewinnermittlung(company, { von: wechsel, bis: zeitraum.bis }),
  ];
}

type Gewinnermittlung = "euer" | "bilanz";

/** Ein Istbetrag, bevor sein Geschäftspartner feststeht */
type IstBetrag = Omit<PlanIst, "partner" | "quelle" | "vorgang"> & { quelle: IstQuelle };

/** Die Beträge der Form 43 nach Zufluss und Abfluss, ohne Umsatzsteuer */
async function istForm43(zeitraum: Zeitraum, q: Db | Tx): Promise<IstBetrag[]> {
  const treffer = (await anteile([zeitraum], q)).filter((a) => imZeitraum(zeitraum, a.datum)).sort((a, b) => a.datum.localeCompare(b.datum));
  return treffer.flatMap((a) => {
    const kostenart = planKostenartForm43(a);
    if (!kostenart) return [];
    const { anlage, rechnungId, belegId, sourceType, sourceId } = a.quelle;
    const quelle = { rechnungId, belegId, zuordnungId: sourceType === "allocation" ? sourceId : null, anlageId: anlage?.id ?? null };
    const restbuchwert = a.euerZeile === "restbuchwert" && anlage ? { restbuchwert: alsPartner(anlage) } : {};
    return [{ kostenart, datum: a.datum, betrag: a.betrag, quelle, ...restbuchwert }];
  });
}

/** Was im Zeitraum schon gezahlt ist, je Kostenart nach Zufluss und Abfluss, auch in Bilanzjahren (#3933) */
export const gezahltJeKostenart = async (zeitraum: Zeitraum, q: Db | Tx = db): Promise<(PlanQuellePosten & { quelle: IstQuelle })[]> =>
  (await istForm43(zeitraum, q)).map(({ kostenart, datum, betrag, quelle }) => ({ kostenart, datum, betrag, quelle }));

/** Die Beträge der Form 01 je Buchung statt als Saldo, die AfA wie dort anteilig aus dem Anlagenverzeichnis */
async function istForm01(zeitraum: Zeitraum, q: Db | Tx): Promise<IstBetrag[]> {
  const jahre = jahreVon(zeitraum, wirtschaftsjahrEinstellung(await loadCompany(q)));
  const [buchungen, anlagen] = [await buchungszeilen(zeitraum, q), await anlagenSalden(await anlagenFuerBwa(jahre, q), q)];
  const betrag = (kontenrahmen: Kontenrahmen, account: string, saldo: number) => {
    // Bilanzkonten und Ergebnisverwendung zeigt die Form 01 nicht
    const kostenart = form01Zeile(kontenrahmen, account) && kostenartOf(kontenrahmen, account);
    // Bestandsveränderungen ergibt erst die Inventur
    return kostenart && kostenart !== "bestandsveraenderungen" ? { kostenart, betrag: form01Betrag(form01KostenartZeile(kostenart), saldo) } : null;
  };
  const ausBuchungen = buchungen.flatMap((b): IstBetrag[] => {
    const ist = betrag(b.kontenrahmen, b.account, b.saldo);
    return ist
      ? [
          {
            ...ist,
            datum: b.datum,
            quelle: b.quelle,
            ...(ist.kostenart === "neutralAufwand" && b.anlage ? { restbuchwert: alsPartner(b.anlage) } : {}),
          },
        ]
      : [];
  });
  const ausAnlagen = anlagen.flatMap((s): IstBetrag[] => {
    const ist = imZeitraum(zeitraum, s.datum) ? betrag(s.kontenrahmen, s.account, s.saldo) : null;
    return ist
      ? [
          {
            ...ist,
            datum: s.datum,
            quelle: { rechnungId: null, belegId: null, zuordnungId: null, anlageId: s.anlage.id },
            ...(ist.kostenart === "neutralAufwand" ? { restbuchwert: alsPartner(s.anlage) } : {}),
          },
        ]
      : [];
  });
  return [...ausBuchungen, ...ausAnlagen];
}

/** Buchungen je Konto wie in den Salden der Form 01 (bwa-form01.ts), mit Rechnung, Beleg oder Anlage */
async function buchungszeilen(zeitraum: Zeitraum, q: Db | Tx) {
  const { journalEntries: e, journalLines: l, allocations: z, writeOffs: w, assets: a } = schema;
  const rows = await q
    .select({
      ...{ datum: e.date, kontenrahmen: e.kontenrahmen, account: l.account },
      saldo: sql<string>`${l.debit} - ${l.credit}`,
      rechnungId: sql<string | null>`case when ${e.sourceType} = 'invoice' then ${e.sourceId} else coalesce(${z.invoiceId}, ${w.invoiceId}) end`,
      belegId: sql<
        string | null
      >`case when ${e.sourceType} in ('document', 'freigabe', 'belegzahlung') then ${e.sourceId} else coalesce(${z.documentId}, ${w.documentId}) end`,
      ...{ zuordnungId: z.id, anlageId: a.id, anlageName: a.name },
    })
    .from(l)
    .innerJoin(e, eq(l.entryId, e.id))
    .leftJoin(z, and(eq(e.sourceType, "allocation"), eq(z.id, e.sourceId)))
    .leftJoin(w, and(eq(e.sourceType, "ausbuchung"), eq(w.id, e.sourceId)))
    .leftJoin(a, and(eq(e.sourceType, "asset"), eq(a.id, e.sourceId)))
    .where(buchungenDerForm01(zeitraum))
    .orderBy(e.date, e.createdAt, l.id);
  const eigene = { SKR03: await loadOwnAccountParents("SKR03", q), SKR04: await loadOwnAccountParents("SKR04", q) };
  return rows.map((r) => ({
    datum: r.datum,
    kontenrahmen: r.kontenrahmen,
    account: resolveOwnAccount(r.kontenrahmen, r.account, eigene[r.kontenrahmen]),
    saldo: Number(r.saldo),
    quelle: { rechnungId: r.rechnungId, belegId: r.belegId, zuordnungId: r.zuordnungId, anlageId: r.anlageId },
    anlage: r.anlageId !== null && r.anlageName !== null ? { id: r.anlageId, name: r.anlageName } : null,
  }));
}

const alsPartner = ({ id, name }: { id: string; name: string }): PlanPartner => ({ schluessel: id, id, name });

type Verweis = Pick<IstQuelle, "rechnungId" | "belegId" | "zuordnungId">;

/**
 * Umsatz und Gegenpartei je Zuordnung, die ohne Beleg direkt auf eine Kategorie gebucht ist. Der Umsatz ist der Vorgang: Eine
 * aufgehobene und neu gebuchte Zuordnung hebt sich darin auf. Den Kontakt zeigt die IBAN, wenn genau einer sie trägt, sonst
 * bleibt der Name aus dem Kontoauszug.
 */
async function direktbuchungen(treffer: readonly { quelle: Verweis }[], q: Db | Tx) {
  const { allocations: z, bankTransactions: t, contacts: c } = schema;
  const ids = [...new Set(treffer.flatMap(({ quelle: v }) => (v.zuordnungId && !v.rechnungId && !v.belegId ? [v.zuordnungId] : [])))];
  const spalten = { id: c.id, name: c.name, ustId: c.ustId, iban: c.iban, bankverbindungen: c.bankverbindungen };
  const kontakte = await q.select(spalten).from(c).where(sql`${c.iban} <> ''`);
  const jeIban = jeSchluessel(
    kontakte.flatMap((k) => bekannteIbans(k).map((bekannt) => ({ ...k, bekannt }))),
    (k) => k.bekannt,
  );
  const direkt = new Map<string, { id: string; kontakt: QuellenAngabe["kontakt"] }>();
  for (const block of bloecke(ids))
    for (const r of await q
      .select({ zuordnung: z.id, umsatz: t.id, name: t.counterpartyName, iban: t.counterpartyIban })
      .from(z)
      .innerJoin(t, eq(t.id, z.transactionId))
      .where(and(inArray(z.id, block), eq(z.kind, "kategorie")))) {
      const passende = r.iban ? (jeIban.get(compactIban(r.iban)) ?? []) : [];
      const kontakt = passende.length === 1 ? passende[0]! : null;
      direkt.set(r.zuordnung, {
        id: r.umsatz,
        kontakt: kontakt ? { id: kontakt.id, name: kontakt.name, namen: [r.name], ustIds: [kontakt.ustId ?? ""] } : { id: null, name: r.name },
      });
    }
  return direkt;
}

/**
 * Kunde bzw. Lieferant einer Buchung und einer Vorlage, zusammengefasst wie in „Warum?“ (lieferantGruppen, #1514), mit und ohne
 * Kontakt. Die Gruppe trägt den Kontakt mit seinem jüngsten Namen, ohne ihn ihren ersten Vorgang. Bei einer Direktbuchung ohne
 * Beleg ist es die Gegenpartei des Bankumsatzes.
 */
async function partnerJeQuelle(treffer: readonly { quelle: Verweis }[], vorlagen: readonly { id: string; kontakt?: QuellenAngabe["kontakt"] }[], q: Db | Tx) {
  const angaben = await quellenAngaben(treffer, q);
  const direkt = await direktbuchungen(treffer, q);
  const umsatz = ({ zuordnungId }: Verweis) => direkt.get(zuordnungId ?? "")?.id ?? null;
  const vorgang = (v: Verweis) => [v.rechnungId, v.belegId].find((id) => id !== null && angaben.has(id)) ?? umsatz(v);
  const kontaktVon = new Map([...[...angaben].map(([id, a]) => [id, a.kontakt] as const), ...[...direkt.values()].map((d) => [d.id, d.kontakt] as const)]);
  const vorgaenge = [...new Set(treffer.map((t) => vorgang(t.quelle)))].flatMap((id) => (id ? [{ id, kontakt: kontaktVon.get(id)! }] : []));
  const alle = [...vorgaenge, ...vorlagen.flatMap(({ id, kontakt }) => (kontakt ? [{ id, kontakt }] : []))];
  const gruppen = lieferantGruppen(alle.map(({ kontakt: k }) => ({ kontaktId: k.id, ustIds: k.ustIds ?? [], namen: [k.name, ...(k.namen ?? [])] })));
  const gruppeVon = new Map(alle.map(({ id }, i) => [id, gruppen[i] ?? null]));
  const partner = new Map<string, PlanPartner>();
  for (const { id, kontakt } of vorgaenge) {
    const schluessel = gruppeVon.get(id);
    if (schluessel && kontakt.name && (kontakt.id || !partner.has(schluessel)))
      partner.set(schluessel, { schluessel, id: kontakt.id ?? id, name: kontakt.name });
  }
  return {
    partner: (quelle: Verweis): PlanPartner | null => partner.get(gruppeVon.get(vorgang(quelle) ?? "") ?? "") ?? null,
    /** Der Bankumsatz einer Direktbuchung ohne Beleg */
    vorgangVon: umsatz,
    schluesselDer: (vorlageId: string) => gruppeVon.get(vorlageId) ?? null,
  };
}
