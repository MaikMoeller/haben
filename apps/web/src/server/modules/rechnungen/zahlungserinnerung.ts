import { addDays, type Cents, ERINNERUNG_TAGE_VORGABE, erinnerungFaellig, erinnerungHindernis } from "@haben/core";
import { and, desc, eq, exists, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { loadMailSettings } from "../mail/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { type Dunning, DunningError, overdueInvoices, profilDerRechnung } from "./dunning.ts";
import { einzeln } from "./einzeln.ts";
import type { Freigabe } from "./entwuerfe-freigeben.ts";
import { createOnce, ratenbetraege, sendOnce, type ZuMahnendeRechnung } from "./external-dunning.ts";
import { mahnTexte } from "./mahnung-texte.ts";

/*
 * Vorbereitete Zahlungserinnerungen (#4064). Haben stellt zusammen, welche überfälligen Rechnungen eingeschalteter Kunden eine
 * Zahlungserinnerung bekommen könnten, gespeichert wird dabei nichts. Erst die Freigabe erstellt die Mahnung der ersten Stufe,
 * ohne Gebühr, Pauschale und Zinsen, und sendet sie an die Adresse, an die Haben die Rechnung geschickt hat.
 *
 * Was dagegen spricht (erinnerungHindernis in @haben/core), prüft die Freigabe an frischen Daten noch einmal, vor dem Erstellen und
 * unmittelbar vor dem Senden: Seit dem Öffnen der Seite kann die Zahlung eingegangen sein. Je Rechnung entsteht höchstens eine Mahnung (createOnce). Scheitert
 * ihr Versand, geht beim nächsten Mal dieselbe hinaus.
 */

/** Was der Bankabgleich dazu weiß. Kommt aus dem Modul bank, das hier nicht importiert werden darf (mahn-bankstand.ts) */
export interface MahnBankstand {
  /** Bis zu welchem Tag Haben alle Umsätze eines dieser Konten ab einem Tag kennt; null, wenn schon der Anfang fehlt */
  umsaetzeBis: (ibans: readonly string[]) => Promise<(iban: string, seit: string) => string | null>;
  /** Rechnungen, zu denen ein nicht zugeordneter Eingang passen kann */
  wartendeEingaenge: (rechnungen: readonly (ZuMahnendeRechnung & { id: string })[]) => Promise<ReadonlySet<string>>;
}

export interface Erinnerung {
  id: string;
  number: string;
  customer: string;
  dueDate: string;
  open: Cents;
  empfaenger: string;
}

/** `empfaenger` leer: Haben hat die Rechnung nie erfolgreich gesendet */
type ErinnerungMitGrund = Erinnerung & { grund: string };
/** `unterbrochen`: Ob die E-Mail hinausging, weiß Haben nicht */
type GescheiterteErinnerung = ErinnerungMitGrund & { unterbrochen: boolean };

interface Stand extends Erinnerung {
  /** Was gegen die Erinnerung spricht, sonst null */
  hindernis: string | null;
  /** Schon freigegeben, aber noch nicht erfolgreich gesendet; `fehler` ist der letzte Grund */
  dunning: Dunning | null;
  fehler: string | null;
  /** Bei einer Ratenzahlung (#4065) die Zahl der fehlenden Raten, sonst undefined */
  raten?: number;
}

/** Festgeschriebene Rechnungen eingeschalteter Kunden, deren Fälligkeit vorbei ist oder die einen Ratenplan haben, mit dem, was die Rechnungsliste nicht nennt */
async function rechnungenMitSchalter(today: string, ids?: readonly string[]) {
  const { invoices: i, contacts: c, mailLog: m, installmentPlans: p } = schema;
  const hatRatenplan = exists(
    db
      .select({ id: p.id })
      .from(p)
      .where(and(eq(p.invoiceId, i.id), isNull(p.liftedOn))),
  );
  const rows = await db
    .select({
      id: i.id,
      currency: i.currency,
      paymentMethod: i.paymentMethod,
      issueDate: i.issueDate,
      iban: sql<string>`replace(coalesce(${i.seller} ->> 'iban', ''), ' ', '')`,
      empfaenger: sql<string | null>`(select ${m.recipient} from ${m} where ${m.invoiceId} = ${i.id} and ${m.kind} = 'rechnung' and ${m.ok}
        order by ${m.createdAt} desc limit 1)`,
    })
    .from(i)
    .innerJoin(c, eq(c.id, i.contactId))
    .where(
      and(
        eq(c.paymentReminders, true),
        eq(i.status, "final"),
        eq(i.kind, "rechnung"),
        or(lt(i.dueDate, today), hatRatenplan),
        ids ? inArray(i.id, [...ids]) : undefined,
      ),
    );
  return new Map(rows.map(({ id, ...rest }) => [id, rest]));
}

/** Letzter gescheiterter Versand je Mahnung; eine erfolgreich gesendete steht mit null darin */
async function versandStand(dunningIds: readonly string[]): Promise<Map<string, string | null>> {
  const m = schema.mailLog;
  if (dunningIds.length === 0) return new Map();
  const rows = await db
    .select({ dunningId: m.dunningId, ok: m.ok, error: m.error })
    .from(m)
    .where(inArray(m.dunningId, [...dunningIds]))
    .orderBy(desc(m.createdAt));
  const gesendet = new Set(rows.filter((r) => r.ok).map((r) => r.dunningId));
  const stand = new Map<string, string | null>();
  for (const { dunningId, error } of rows) if (dunningId && !stand.has(dunningId)) stand.set(dunningId, gesendet.has(dunningId) ? null : (error ?? ""));
  return stand;
}

// Die nächste Stufe von Hand beruft sich im Text der Vorlage auf die Zahlungserinnerung (dunningTexts)
const VON_HAND = "Mahne die Rechnung von Hand und nimm aus dem Text den Verweis auf die Zahlungserinnerung heraus.";
const BETRAG_GEAENDERT = `Die Erinnerung ging nie hinaus, und der offene Betrag ist ein anderer. ${VON_HAND}`;
const FRIST_UM = `Die Erinnerung ging nie hinaus, und ihre Frist ist um. ${VON_HAND}`;
const UNTERBROCHEN = "Der Versand wurde unterbrochen. Sieh im Postfach unter „Gesendet“ nach, bevor du erneut sendest.";

/** Warum eine schon freigegebene Erinnerung nicht mehr hinausgeht; am letzten Tag ihrer Frist käme sie zu spät */
const ueberholt = ({ lastDunning, open }: { lastDunning: Dunning | null; open: Cents }, today: string): string | null => {
  if (!lastDunning) return null;
  if (lastDunning.open !== open) return BETRAG_GEAENDERT;
  return lastDunning.dueDate <= today ? FRIST_UM : null;
};

/** Alle Rechnungen, für die eine Erinnerung ansteht, mit dem, was dagegen spricht; `ids` schränkt auf einzelne ein */
async function staende(today: string, bank: MahnBankstand, ids?: readonly string[]): Promise<Stand[]> {
  const mitSchalter = await rechnungenMitSchalter(today, ids);
  // Ohne eingeschalteten Kunden kostet die Übersicht nur diese eine Abfrage
  if (mitSchalter.size === 0) return [];
  const [{ dunning: einstellung }, ueberfaellig] = await Promise.all([loadCompany(), overdueInvoices(today)]);
  const tage = einstellung.reminderAfterDays ?? ERINNERUNG_TAGE_VORGABE;
  const dran = ueberfaellig.filter((r) => mitSchalter.has(r.id) && erinnerungFaellig(r.dueDate, tage, today));
  const versand = await versandStand(dran.flatMap((r) => (r.lastDunning?.prepared ? [r.lastDunning.id] : [])));
  const offen = dran.filter(({ nextLevel, lastDunning }) => {
    if (nextLevel === 1) return true;
    // Eine freigegebene, die nie hinausging, bleibt sichtbar, bis die nächste Stufe erstellt ist
    return lastDunning?.prepared === true && versand.get(lastDunning.id) !== null;
  });
  const umsaetzeBis = await bank.umsaetzeBis(offen.map((r) => mitSchalter.get(r.id)!.iban).filter(Boolean));
  const geprueft = offen.map((r) => {
    const { iban, issueDate, ...fakten } = mitSchalter.get(r.id)!;
    const alle = {
      ...fakten,
      documentType: r.documentType,
      abgetreten: r.abgetreten,
      gesperrtBis: r.hold?.until ?? null,
      umsaetzeBis: iban ? umsaetzeBis(iban, issueDate) : null,
    };
    return {
      rechnung: r,
      fakten: alle,
      hindernis: ueberholt({ lastDunning: r.lastDunning, open: r.faellig.betrag }, today) ?? erinnerungHindernis({ ...alle, eingangWartet: false }, today),
    };
  });
  // Der Bankabgleich ist die teuerste Prüfung: nur noch für das, was sonst hinausginge
  const wartend = await bank.wartendeEingaenge(
    geprueft
      .filter((g) => !g.hindernis)
      .map(({ rechnung: r }) => ({ id: r.id, number: r.number!, paymentReference: r.paymentReference, open: r.open, raten: ratenbetraege(r, today) })),
  );
  return geprueft.map(({ rechnung: r, fakten, hindernis }) => ({
    id: r.id,
    number: r.number!,
    customer: r.customer,
    dueDate: r.dueDate,
    open: r.faellig.betrag,
    empfaenger: fakten.empfaenger ?? "",
    hindernis: hindernis ?? erinnerungHindernis({ ...fakten, eingangWartet: wartend.has(r.id) }, today),
    dunning: r.lastDunning,
    fehler: r.lastDunning ? versand.get(r.lastDunning.id) || UNTERBROCHEN : null,
    raten: r.faellig.raten?.length,
  }));
}

/** Für die Seite und „Zu erledigen“: was hinausgehen könnte, was angehalten ist und was nach der Freigabe nicht hinausging */
export async function zahlungserinnerungen(
  today: string,
  bank: MahnBankstand,
): Promise<{ bereit: Erinnerung[]; angehalten: ErinnerungMitGrund[]; nichtGesendet: GescheiterteErinnerung[] }> {
  const alle = await staende(today, bank);
  const zeile = ({ hindernis: _, dunning: __, fehler: ___, raten: ____, ...erinnerung }: Stand): Erinnerung => erinnerung;
  return {
    bereit: alle.filter((s) => !s.hindernis && !s.dunning).map(zeile),
    angehalten: alle.flatMap((s) => (s.hindernis ? [{ ...zeile(s), grund: s.hindernis }] : [])),
    nichtGesendet: alle.flatMap((s) => (!s.hindernis && s.dunning ? [{ ...zeile(s), grund: s.fehler!, unterbrochen: s.fehler === UNTERBROCHEN }] : [])),
  };
}

const NICHT_MEHR_DRAN = "Die Erinnerung steht nicht mehr an: Die Rechnung ist bezahlt, schon gemahnt oder am Kunden ausgeschaltet.";
const GEAENDERT = "Betrag oder Empfänger haben sich geändert. Prüf die Erinnerung noch einmal.";
const OHNE_ZUGANG = "Es ist kein E-Mail-Zugang eingerichtet (Einstellungen › E-Mail-Versand).";

/** Was die Seite gezeigt hat; weicht der Stand davon ab, geht nichts hinaus */
export type FreizugebendeErinnerung = Pick<Erinnerung, "id" | "open" | "empfaenger">;

/** Mahnung der ersten Stufe zum gezeigten Betrag, unter der Sperre der Rechnung; null, wenn gerade jemand anders gemahnt hat */
async function erstelle(actor: string, { id: invoiceId, open, raten }: Stand, today: string): Promise<Dunning | null> {
  const [invoice] = await db.select({ documentType: schema.invoices.documentType }).from(schema.invoices).where(eq(schema.invoices.id, invoiceId));
  const [{ dunning }, texte] = await Promise.all([loadCompany(), mahnTexte(await profilDerRechnung(invoiceId), invoice?.documentType ?? null, raten)]);
  const input = { invoiceId, level: 1 as const, dueDate: addDays(today, dunning.deadlineDays), fee: 0, flatFee: false, interest: null, ...texte[1] };
  const { dunning: erstellt } = await createOnce(actor, input, today, { confirmed: { total: open }, prepared: true });
  return erstellt.prepared ? erstellt : null;
}

/** Warum die gezeigte Erinnerung nach dem heutigen Stand nicht hinausgeht, sonst null */
function sprichtDagegen(stand: Stand | undefined, gezeigt: FreizugebendeErinnerung): string | null {
  if (!stand) return NICHT_MEHR_DRAN;
  if (stand.hindernis) return stand.hindernis;
  return stand.open !== gezeigt.open || stand.empfaenger !== gezeigt.empfaenger ? GEAENDERT : null;
}

async function gibFrei(actor: string, gezeigt: FreizugebendeErinnerung, today: string, bank: MahnBankstand): Promise<Freigabe> {
  const lies = async () => (await staende(today, bank, [gezeigt.id]))[0];
  const stand = await lies();
  const abgelehnt = (fehler: string): Freigabe => ({ id: gezeigt.id, nummer: stand?.number ?? null, fehler, versand: null });
  const grund = sprichtDagegen(stand, gezeigt);
  if (!stand || grund) return abgelehnt(grund ?? NICHT_MEHR_DRAN);
  const dunning = stand.dunning ?? (await erstelle(actor, stand, today));
  if (!dunning) return abgelehnt(NICHT_MEHR_DRAN);
  const wege = { to: stand.empfaenger, hindernis: async () => sprichtDagegen(await lies(), gezeigt) };
  return { id: stand.id, nummer: stand.number, fehler: null, versand: await sendOnce(actor, dunning.id, today, wege) };
}

/** Erstellt und sendet die gewählten Erinnerungen nacheinander; eine schon erstellte, deren Versand scheiterte, geht erneut hinaus */
export async function gibErinnerungenFrei(actor: string, auswahl: readonly FreizugebendeErinnerung[], today: string, bank: MahnBankstand): Promise<Freigabe[]> {
  // Ohne Zugang entstünde eine Mahnung, die niemand bekommt
  const mitZugang = (await loadMailSettings()) !== null;
  const ergebnis: Freigabe[] = [];
  for (const gezeigt of auswahl) {
    const kaputt = (fehler: string): Freigabe => ({ id: gezeigt.id, nummer: null, fehler, versand: null });
    const arbeit = async () => {
      if (!mitZugang) throw new DunningError(OHNE_ZUGANG);
      return gibFrei(actor, gezeigt, today, bank);
    };
    ergebnis.push(await einzeln("Freigeben einer Zahlungserinnerung", arbeit, kaputt));
  }
  return ergebnis;
}
