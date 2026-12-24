import { EUER_IAB_KORREKTUREN, type EuerFigures } from "@haben/elster";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { type Abgabeart, protokollSpalten } from "../elster/index.ts";
import type { VerlaufForm } from "./typen.ts";

export async function submissions(year: number) {
  return (
    db
      .select({
        id: schema.annualSubmissions.id,
        betriebId: schema.annualSubmissions.betriebId,
        // Der Name des Betriebs jetzt: Der Verlauf zeigt ihn auch, wenn die Betriebe danach ausgeschaltet sind (#484)
        betriebName: schema.betriebe.name,
        form: schema.annualSubmissions.form,
        kind: schema.annualSubmissions.kind,
        ok: schema.annualSubmissions.ok,
        code: schema.annualSubmissions.code,
        message: schema.annualSubmissions.message,
        transferTicket: schema.annualSubmissions.transferTicket,
        correctsId: schema.annualSubmissions.correctsId,
        filedOn: schema.annualSubmissions.filedOn,
        note: schema.annualSubmissions.note,
        amount: sql<number | null>`(${schema.annualSubmissions.figures}->>'amount')::bigint`.mapWith(Number),
        hasPdf: sql<boolean>`${schema.annualSubmissions.protocolPdf} is not null`,
        createdAt: schema.annualSubmissions.createdAt,
      })
      .from(schema.annualSubmissions)
      .leftJoin(schema.betriebe, eq(schema.betriebe.id, schema.annualSubmissions.betriebId))
      // Die E-Bilanz steht auf der Abschluss-Seite (ebilanz.ts)
      .where(and(eq(schema.annualSubmissions.year, year), inArray(schema.annualSubmissions.form, ["ust", "euer", "est", "kst", "gewst"])))
      .orderBy(desc(schema.annualSubmissions.createdAt))
      .then((rows) => rows as (Omit<(typeof rows)[number], "form"> & { form: VerlaufForm })[])
  );
}

export type Verlauf = Awaited<ReturnType<typeof submissions>>;

/**
 * Die gültige Übermittlung (eine Berichtigung ersetzt ihre Vorgängerin) und der Vermerk einer Erklärung aus dem Verlauf des Jahres;
 * `betriebId`: die Abgabe dieses Betriebs, null die der Firma (#484). Der Vermerk zeigt, was die Übersicht davon braucht.
 */
export function abgabeImVerlauf(history: Verlauf, form: VerlaufForm, betriebId: string | null) {
  const ersetzt = new Set(history.filter((h) => h.kind === "send" && h.ok).map((h) => h.correctsId));
  const eigene = history.filter((h) => h.form === form && h.betriebId === betriebId);
  const sent = eigene.find((h) => h.kind === "send" && h.ok && !ersetzt.has(h.id)) ?? null;
  const vermerk = eigene.find((h) => h.kind === "vermerk" && h.ok);
  const submitted = vermerk && {
    id: vermerk.id,
    filedOn: vermerk.filedOn,
    transferTicket: vermerk.transferTicket,
    note: vermerk.note,
    amount: vermerk.amount,
    hasPdf: vermerk.hasPdf,
  };
  return { sent, submitted: submitted ?? null };
}

export function iabBerichtigungNoetig(vorher: Record<string, unknown>, aktuell: EuerFigures): boolean {
  return [...EUER_IAB_KORREKTUREN, "iabHerabsetzung" as const].some((feld) => (vorher[feld] ?? 0) !== (aktuell[feld] ?? 0));
}

export async function gesendeteEuerWerte(id: string) {
  const [abgabe] = await db.select({ figures: schema.annualSubmissions.figures }).from(schema.annualSubmissions).where(eq(schema.annualSubmissions.id, id));
  return abgabe?.figures ?? {};
}

/** Der Name als Teil eines Dateinamens: Umlaute umgeschrieben, sonst nur Buchstaben und Ziffern mit Bindestrichen */
const dateiteil = (name: string) =>
  name
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/Ä/g, "Ae")
    .replace(/Ö/g, "Oe")
    .replace(/Ü/g, "Ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

export async function loadAnnualProtocol(id: string) {
  const [row] = await db
    .select({
      form: schema.annualSubmissions.form,
      year: schema.annualSubmissions.year,
      pdf: schema.annualSubmissions.protocolPdf,
      betrieb: schema.betriebe.name,
    })
    .from(schema.annualSubmissions)
    .leftJoin(schema.betriebe, eq(schema.betriebe.id, schema.annualSubmissions.betriebId))
    .where(eq(schema.annualSubmissions.id, id));
  if (!row?.pdf) return null;
  const name = {
    ust: "Umsatzsteuererklaerung",
    euer: "EUER",
    est: "Einkommensteuererklaerung",
    kst: "Koerperschaftsteuererklaerung",
    gewst: "Gewerbesteuererklaerung",
    ebilanz: "E-Bilanz",
  }[row.form];
  // Die Anlage EÜR je Betrieb trägt den Namen des Betriebs im Dateinamen, damit die Protokolle auseinanderzuhalten sind
  const betrieb = row.betrieb && dateiteil(row.betrieb);
  return { pdf: row.pdf, filename: `${name}-${row.year}${betrieb ? `-${betrieb}` : ""}-Protokoll.pdf` };
}

export const FORM_LABEL = {
  ust: "Umsatzsteuererklärung",
  euer: "Anlage EÜR",
  kst: "Körperschaftsteuererklärung",
  gewst: "Gewerbesteuererklärung",
  ebilanz: "E-Bilanz",
} as const;

export interface GesendeteErklaerung {
  form: keyof typeof FORM_LABEL;
  year: number;
  figures: Record<string, unknown>;
  correctsId: string | null;
  /** Anlage EÜR je Betrieb (#484) */
  betriebId?: string | null;
  /** Nur für den Titel: Die unklare Übermittlung sperrt alle Betriebe des Jahres, er sagt, bei welchem nachzufragen ist */
  betriebName?: string | undefined;
}

/** Alle Jahreserklärungen und die E-Bilanz verwenden denselben Übertragungsnachweis */
export const jahreserklaerungAbgabe: Abgabeart<GesendeteErklaerung, "jahreserklaerung"> = {
  art: "jahreserklaerung",
  titel: ({ form, year, betriebName }) => `${FORM_LABEL[form]} ${year}${betriebName ? ` „${betriebName}“` : ""}`,
  protokollieren: async (tx, versuch) => {
    const { betriebName: _nurTitel, ...daten } = versuch.daten;
    await tx.insert(schema.annualSubmissions).values({ ...daten, ...protokollSpalten(versuch) });
  },
};
