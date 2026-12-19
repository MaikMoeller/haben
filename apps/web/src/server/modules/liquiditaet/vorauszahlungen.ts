import { isEinzelunternehmen } from "@haben/core";
import {
  addDays,
  STEUERARTEN,
  steuerartenFor,
  steuerGruppe,
  VORAUSZAHLUNGS_ARTEN,
  vorauszahlungsPosten,
  type Cents,
  type LiquiditaetsPosten,
  type VorauszahlungsArt,
} from "@haben/core";
import { sql } from "drizzle-orm";
import { db } from "../../db/index.ts";
import type { Kontext } from "./kontext.ts";

/*
 * Ertragsteuer-Vorauszahlungen (#1381). Haben speichert keine Bescheidbeträge; Vorschlag bis zu einer Eingabe laut Bescheid:
 * die letzte im Bankabgleich zugeordnete Zahlung je Steuerart fortschreiben (erwartet). Ohne Zahlung fehlt die Steuerart;
 * eine Steuer schätzt Haben nicht (#2739), für die Einkommensteuer sagt das ein Hinweis auf der Seite. Im Einzelunternehmen sind Einkommensteuer, Soli und Kirchensteuer privat (§ 12 Nr. 3 EStG):
 * Sie stehen trotzdem als Abfluss, weil sie meist vom Geschäftskonto gehen, und tragen „privat“. Ein Termin nach der
 * letzten Zahlung, der vor heute lag und nicht gezahlt ist, bleibt als überfällig stehen (liquiditaet-steuern.ts).
 */

/** Eine Zahlung ist nur dann eine Vorauszahlung, wenn sie höchstens so alt ist; älter gilt die Festsetzung als überholt */
const LETZTE_ZAHLUNG_TAGE = 400;

interface Zahlung {
  art: VorauszahlungsArt;
  /** Positiv */
  betrag: Cents;
  datum: string;
  transactionId: string;
}

/**
 * Letzte Zahlung je Steuerart: Teil „Steuer“, Ausgang, nicht aufgehoben, für das Jahr der Zahlung. Eine Zahlung für ein
 * früheres Jahr ist eine Nachzahlung aus dem Bescheid, keine Vorauszahlung. Das Jahr der Zahlung ist das Wirtschaftsjahr,
 * in dem sie liegt: Bei abweichendem Wirtschaftsjahr laufen die Vorauszahlungen eines Jahres in dem Wirtschaftsjahr, das
 * in ihm endet (§ 31 Abs. 2 KStG, § 19 Abs. 2 GewStG, #2880); im Kalenderjahr ist es dasselbe.
 */
async function letzteZahlungen(heute: string): Promise<Zahlung[]> {
  const rows = await db.execute<{ art: VorauszahlungsArt; betrag: number; datum: string; transaction_id: string }>(sql`
    select distinct on (a.tax_type) a.tax_type as art, -a.amount as betrag, coalesce(a.date, t.booking_date)::text as datum,
      a.transaction_id
    from allocations a join bank_transactions t on t.id = a.transaction_id
    where a.kind = 'steuer' and a.tax_item = 'steuer' and a.reverses_id is null and a.amount < 0
      and not exists (select 1 from allocations r where r.reverses_id = a.id)
      and a.tax_type in (${sql.join(
        VORAUSZAHLUNGS_ARTEN.map((a) => sql`${a}`),
        sql`, `,
      )})
      and a.tax_year = haben_wirtschaftsjahr(coalesce(a.date, t.booking_date))
      and coalesce(a.date, t.booking_date) between ${addDays(heute, -LETZTE_ZAHLUNG_TAGE)} and ${heute}
    order by a.tax_type, coalesce(a.date, t.booking_date) desc, a.created_at desc`);
  return [...rows].map((r) => ({ art: r.art, betrag: Number(r.betrag), datum: r.datum, transactionId: r.transaction_id }));
}

/** Hinweis, solange keine Zahlung zur Einkommensteuer zugeordnet ist: Die Vorschau zeigt dann keine Vorauszahlung */
export const EST_VORAUSZAHLUNG_UNBEKANNT =
  "Einkommensteuer-Vorauszahlungen fehlen in der Vorschau, weil im Bankabgleich noch keine Zahlung dazu zugeordnet ist. Ab der ersten zugeordneten Zahlung schreibt Haben sie fort.";

export async function vorauszahlungPosten(k: Kontext): Promise<{ posten: LiquiditaetsPosten[]; hinweise: string[] }> {
  const einzelunternehmen = isEinzelunternehmen(k.rechtsform);
  // Keine Einkommensteuer-Vorauszahlungen festgesetzt (#1240): auch keine für Soli und Kirchensteuer. Die GmbH hat keine
  // Einkommensteuer (steuerartenFor), zahlt den Soli aber auf die Körperschaftsteuer
  const ohneEst = einzelunternehmen && k.taxpayer.keineVorauszahlungen === true;
  const arten = steuerartenFor(k.rechtsform).filter(
    (art): art is VorauszahlungsArt => (VORAUSZAHLUNGS_ARTEN as readonly string[]).includes(art) && !(ohneEst && ["est", "soli", "kist"].includes(art)),
  );
  const zahlungen = (await letzteZahlungen(k.heute)).filter((z) => arten.includes(z.art));
  const gemeinsam = { heute: k.heute, bis: k.bis, bundesland: k.bundesland, bankdatenAb: k.bankdatenAb };
  const posten = zahlungen.flatMap((z) =>
    vorauszahlungsPosten({
      ...gemeinsam,
      art: z.art,
      betrag: z.betrag,
      letzteZahlung: z.datum,
      text: `${STEUERARTEN[z.art]}, wie zuletzt gezahlt`,
      quelleId: z.transactionId,
      privat: steuerGruppe(z.art, k.rechtsform) === "privat",
    }),
  );
  const estGezahlt = zahlungen.some((z) => ["est", "soli", "kist"].includes(z.art));
  return { posten, hinweise: einzelunternehmen && !ohneEst && !estGezahlt ? [EST_VORAUSZAHLUNG_UNBEKANNT] : [] };
}
