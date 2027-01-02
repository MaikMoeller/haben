import { gemeldeterStand, monthsOfPeriod, normalizeUstId, type VatPeriod, zmBerichtigung } from "@haben/core";
import type { BetroffeneVoranmeldung } from "../../../lib/voranmeldung-frage.ts";
import { mitPruefungVorAbschluss } from "../../db/actor.ts";
import { db, type Db, type Tx } from "../../db/index.ts";
import { type Invoice, withdrawForeignInvoice } from "../rechnungen/index.ts";
import { betroffeneVoranmeldungen } from "./voranmeldung-frage.ts";
import { sentMeldungen, zmZeilen } from "./zm.ts";
import { gemeldeteZmZeitraeume } from "./zm-gemeldet.ts";
import { zmQuellen } from "./zm-quellen.ts";

/*
 * Was eine zurückgenommene Übernahme (#3969) an abgegebenen Meldungen ändert. Die Voranmeldung stimmt nach der neuen Übernahme
 * wieder, wenn nur der Kunde falsch war. Die Zusammenfassende Meldung nennt dagegen jeden Kunden mit seiner USt-IdNr.: War
 * der Kunde falsch, ist sie falsch, obwohl Kz 21 und 41 gleich bleiben, und der Abgleich mit den Kennzahlen (zm-pruefen.ts)
 * bemerkt es nicht. Sie ist innerhalb eines Monats zu berichtigen (§ 18a Abs. 10 UStG).
 * https://www.gesetze-im-internet.de/ustg_1980/__18a.html
 */

export interface RuecknahmeFolgen {
  /** Abgegebene Voranmeldungen, deren Kennzahlen die Gegenbuchung ändert, mit der Wirkung auf die Steuer */
  voranmeldungen: BetroffeneVoranmeldung[];
  /** Abgegebene Zusammenfassende Meldungen, in denen die Rechnung steht */
  zm: VatPeriod[];
}

type Meldefall = Pick<Invoice, "taxTreatment">;
const ustIdVon = ({ buyer }: Pick<Invoice, "buyer">) => normalizeUstId(buyer?.ustId ?? "");
const inZm = ({ taxTreatment }: Meldefall) => taxTreatment === "reverse_charge" || taxTreatment === "ig_lieferung";

/** Trägt das Ergebnis aus der Transaktion, die danach nichts hinterlassen soll */
class NurGeprueft extends Error {
  constructor(readonly voranmeldungen: BetroffeneVoranmeldung[]) {
    super("Nur geprüft");
  }
}

/** Nimmt die Übernahme probeweise zurück und verwirft alles wieder; so zählt genau, was die Gegenbuchung ändern würde */
async function geaenderteVoranmeldungen(actor: string, id: string): Promise<BetroffeneVoranmeldung[]> {
  try {
    await mitPruefungVorAbschluss(
      async (tx) => {
        throw new NurGeprueft(await betroffeneVoranmeldungen(tx));
      },
      () => withdrawForeignInvoice(actor, id),
    );
  } catch (error) {
    if (error instanceof NurGeprueft) return error.voranmeldungen;
    throw error;
  }
  return [];
}

/** Für die Rückfrage vor der Rücknahme; wirft den Grund, wenn sie nicht geht */
export async function ruecknahmeFolgen(actor: string, invoice: Pick<Invoice, "id" | "taxTreatment" | "buyer">): Promise<RuecknahmeFolgen> {
  const zm: VatPeriod[] = [];
  if (inZm(invoice)) {
    for (const period of await gemeldeteZmZeitraeume(db)) {
      // Vor der Übernahme abgegeben, nennt die Meldung den Kunden vielleicht gar nicht
      const gemeldet = gemeldeterStand(await sentMeldungen(period, db)).some((zeile) => zeile.ustId === ustIdVon(invoice));
      if (gemeldet && (await zmQuellen(period, db)).some((quelle) => quelle.invoiceId === invoice.id)) zm.push(period);
    }
  }
  return { voranmeldungen: await geaenderteVoranmeldungen(actor, invoice.id), zm };
}

/** Abgegebene Meldungen, die nach der Rücknahme für die USt-IdNr. des alten Kunden noch zu berichtigen sind; leer, sobald das geschehen ist */
export async function zmBerichtigungOffen(
  invoice: Pick<Invoice, "taxTreatment" | "buyer" | "issueDate" | "serviceFrom" | "serviceTo" | "igDeliveryReportDate">,
  q: Db | Tx = db,
): Promise<VatPeriod[]> {
  if (!inZm(invoice)) return [];
  const ustId = ustIdVon(invoice);
  const monate = new Set(
    [invoice.issueDate, invoice.serviceFrom, invoice.serviceTo, invoice.igDeliveryReportDate].flatMap((tag) => (tag ? [tag.slice(0, 7)] : [])),
  );
  const offen: VatPeriod[] = [];
  for (const period of await gemeldeteZmZeitraeume(q)) {
    if (!monthsOfPeriod(period).some((m) => monate.has(`${m.year}-${String(m.month).padStart(2, "0")}`))) continue;
    const berichtigung = zmBerichtigung(gemeldeterStand(await sentMeldungen(period, q)), zmZeilen(await zmQuellen(period, q)));
    if (berichtigung.some((zeile) => zeile.ustId === ustId)) offen.push(period);
  }
  return offen;
}
