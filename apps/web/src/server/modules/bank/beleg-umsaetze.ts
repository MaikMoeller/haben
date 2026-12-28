import {
  aktiveBankverbindungen,
  type BelegUmsaetze,
  belegUmsaetze,
  documentOpen,
  nenntPosten,
  type OpenItem,
  type OwnAccount,
  suggestDirectBooking,
  suggestMatches,
  type Suggestion,
} from "@haben/core";
import { eq } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { ustvaOpenItems } from "../umsatzsteuer/index.ts";
import { ownAccounts } from "./accounts.ts";
import { documentPayees, ibanDecisions, payeeIbans } from "./document-payees.ts";
import { referenzGegenbuchungen } from "./geldtransit-referenz.ts";
import { geldtransitVorschlag } from "./geldtransit-vorschlag.ts";
import { openItems } from "./offene-posten.ts";
import { offeneMitBetrag } from "./transaction-list.ts";
import { vorschlagsverteilung } from "./vorschlaege-verteilen.ts";

/** Was gerade im Formular steht, auch ungespeichert; `gross` ist der gezahlte Betrag in Euro */
export interface BelegEingaben {
  id: string;
  supplierName: string;
  supplierContactId: string | null;
  invoiceNumber: string;
  documentDate: string;
  dueDate: string | null;
  gross: number;
  payment: "bank" | "privat" | "kasse";
}

/** Ein Umsatz am Beleg, nur was die Seite zeigt */
interface UmsatzAmBeleg {
  id: string;
  bookingDate: string;
  amount: number;
  counterpartyName: string;
  kontoId: string;
  konto: string;
  /** Umsatz auf einem privaten Konto: Die Zuordnung bucht eine Einlage */
  privat: boolean;
}

const KEINE: BelegUmsaetze<UmsatzAmBeleg> = { treffer: [], belegdatum: null };

/**
 * Ganz offene Umsätze, die zu einem noch nicht gebuchten Beleg passen (#3876), nur lesend. Was im
 * Bankabgleich mindestens so gut zu etwas anderem passt oder dort Geldtransit, Privatentnahme oder Umsatzsteuer ist, fehlt:
 * Sonst widersprächen sich die Seiten.
 */
export async function umsaetzeZumBeleg(
  eingaben: BelegEingaben,
  { ohnePrivatkonten = eingaben.payment !== "bank" } = {},
): Promise<BelegUmsaetze<UmsatzAmBeleg>> {
  const { id, payment } = eingaben;
  const [doc] = await db.select({ status: schema.documents.status }).from(schema.documents).where(eq(schema.documents.id, id));
  const open = documentOpen(eingaben.gross, 0);
  if (doc?.status !== "neu" || open === 0) return KEINE;
  const own = await ownAccounts();
  const konten = new Map(own.map((konto) => [konto.id, konto]));
  const offene = (await offeneMitBetrag([open])).filter((umsatz) => {
    const konto = konten.get(umsatz.bankAccountId);
    // Vom privaten Konto bezahlt ist privat bezahlt, kein Widerspruch zur Angabe
    return konto && !(ohnePrivatkonten && konto.purpose === "privat");
  });
  if (offene.length === 0) return KEINE;
  const beleg: OpenItem = {
    type: "document",
    id,
    number: eingaben.invoiceNumber,
    date: eingaben.documentDate,
    dueDate: eingaben.dueDate,
    open,
    partyName: eingaben.supplierName,
    partyIbans: await ibansDesLieferanten(id, eingaben.supplierContactId),
  };
  const [direkt, gebucht] = [await ohnePosten(offene, own), await vorschlaegeImBankabgleich(offene, own)];
  const frei = offene.filter((umsatz) => {
    if (direkt.has(umsatz.id)) return false;
    const hier = suggestMatches(umsatz, [beleg], 1);
    const dort = gebucht.get(umsatz.id) ?? [];
    // Eine Rate, die einen gebuchten Beleg nennt, gehört dorthin, auch wenn ihr Betrag hier genau passt. Eine Voranmeldung
    // gilt schon mit „USt“ und Monat im Zweck als genannt, das reicht nicht
    if (nennt(dort.filter(({ item }) => item.type === "document")) && !nennt(hier)) return false;
    // Bei Gleichstand gilt der Bankabgleich; nennt der Umsatz diesen Beleg, zählt ein Teilbetrag auf einen anderen nicht
    return hoechstePunkte(hier) > hoechstePunkte(dort);
  });
  // Vergleicht mit dem ganzen Umsatz: Ein Rest nach einer Teilzuordnung zählt nicht
  const { treffer, belegdatum } = belegUmsaetze(beleg, frei, payment);
  return {
    belegdatum,
    treffer: treffer.map(({ umsatz, ...rest }) => ({
      ...rest,
      umsatz: {
        id: umsatz.id,
        bookingDate: umsatz.bookingDate,
        amount: umsatz.amount,
        counterpartyName: umsatz.counterpartyName,
        kontoId: umsatz.bankAccountId,
        konto: konten.get(umsatz.bankAccountId)!.name,
        privat: konten.get(umsatz.bankAccountId)!.purpose === "privat",
      },
    })),
  };
}

/** Für die Steuerberatung: Sie ändert nichts im Formular, deshalb zählt nur der gespeicherte Beleg, nie ein Betrag aus der Anfrage. Umsätze privater Konten fehlen immer */
export async function umsaetzeZumGespeichertenBeleg(id: string): Promise<BelegUmsaetze<UmsatzAmBeleg>> {
  const d = schema.documents;
  const [doc] = await db
    .select({
      supplierName: d.supplierName,
      supplierContactId: d.supplierContactId,
      invoiceNumber: d.invoiceNumber,
      documentDate: d.documentDate,
      dueDate: d.dueDate,
      gross: d.gross,
      payment: d.payment,
      currency: d.currency,
    })
    .from(d)
    .where(eq(d.id, id));
  const { documentDate } = doc ?? {};
  // Fremdwährung wie im Formular: Sie kommt mit Kursdifferenz an
  if (!doc || !documentDate || doc.currency !== "EUR") return KEINE;
  return umsaetzeZumBeleg({ ...doc, id, documentDate }, { ohnePrivatkonten: true });
}

type Offene = Awaited<ReturnType<typeof offeneMitBetrag>>;

const nennt = (vorschlaege: Suggestion[]) => vorschlaege.some(({ reasons }) => reasons.some(nenntPosten));
const hoechstePunkte = (vorschlaege: Suggestion[]) => Math.max(0, ...vorschlaege.map(({ score }) => score));

/** Offene Posten je Umsatz: gebuchte Belege, Rechnungen und Voranmeldungen, verteilt wie im Bankabgleich */
async function vorschlaegeImBankabgleich(umsaetze: Offene, own: OwnAccount[]): Promise<Map<string, Suggestion[]>> {
  const [posten, voranmeldungen] = await Promise.all([openItems(), ustvaOpenItems()]);
  const verteilt = await vorschlagsverteilung(posten, own)(umsaetze);
  return new Map(umsaetze.map((umsatz) => [umsatz.id, [...(verteilt.get(umsatz.id) ?? []), ...suggestMatches(umsatz, voranmeldungen, 1)]]));
}

/**
 * Was der Bankabgleich ohne Beleg vorschlägt: Geldtransit, Privatentnahme, Umsatzsteuer auf dem Steuerkonto. Nach der
 * Gegenbuchung sucht `geldtransitVorschlag` je Umsatz, deshalb nur, wo der Vorschlag von ihr abhängt: Ein Einkauf mit PayPal
 * ist ohne sie eine Zahlung, zu der ein Beleg fehlt.
 */
async function ohnePosten(umsaetze: Offene, own: OwnAccount[]): Promise<Set<string>> {
  const ids = new Set((await referenzGegenbuchungen(umsaetze, own)).keys());
  for (const umsatz of umsaetze) {
    const konto = own.find((k) => k.id === umsatz.bankAccountId)!;
    const direkt = suggestDirectBooking(umsatz, konto, own);
    if (ids.has(umsatz.id) || !direkt) continue;
    if (!direkt.requiresCounterpart || (await geldtransitVorschlag(umsatz, konto, own)).direct) ids.add(umsatz.id);
  }
  return ids;
}

/** Wie im Bankabgleich (`payeeIbans`), mit dem Kontakt aus dem Formular statt dem gespeicherten */
async function ibansDesLieferanten(id: string, contactId: string | null): Promise<string[]> {
  const payee = (await documentPayees([id])).get(id);
  if (!payee) return [];
  const c = schema.contacts;
  const [kontakt] = contactId ? await db.select({ iban: c.iban, bankverbindungen: c.bankverbindungen }).from(c).where(eq(c.id, contactId)) : [];
  return payeeIbans({ ...payee, bankverbindungen: aktiveBankverbindungen(kontakt ?? {}) }, (await ibanDecisions([id])).get(id) ?? []);
}
