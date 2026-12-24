import { istPrivatentnahme } from "@haben/core";
import type { Tx } from "../../db/index.ts";
import { gbrPartnerWahl, gbrPrivatZeilen, type loadCompany } from "../stammdaten/index.ts";
import type { Document } from "./documents.ts";
import type { Belegposition } from "./positionen.ts";

/** Wie gebucht wird: in der GbR der Gesellschafter einer Privateinlage oder eines Privatanteils (#2540) */
export interface BelegBuchenOptionen {
  gbrPartnerNumber?: number;
  /** Stand, den die Seite des Belegs zeigt (lockOpen); ohne ihn gilt der gespeicherte, etwa bei Dauerbelegen */
  version?: string;
}

/**
 * GbR (#2540): ob der gespeicherte Beleg beim Buchen ein Privatkonto berührt, wie der Buchungsdialog es am Formular
 * entscheidet (belegVerlangtGesellschafter). Für die Prüfung, bevor es Buchungszeilen gibt: ohne Kurs des Monats.
 */
export function belegBeruehrtPrivatkonto(
  company: Pick<Awaited<ReturnType<typeof loadCompany>>, "rechtsform">,
  doc: Pick<Document, "payment" | "privateShare">,
  positionen: readonly Belegposition[],
): boolean {
  if (company.rechtsform !== "gbr") return false;
  // Eine Entnahme über 0,00 € ergibt keine Buchungszeile; das Formular schickt sie gar nicht. Berechnet eine Rechnung nur
  // Steuer nach, hat ihr Privatanteil kein Netto, aber Steuer
  const entnahme = (p: Belegposition) => p.category !== null && istPrivatentnahme(p.category) && (p.net !== 0 || p.tax !== 0 || Boolean(p.originalNet));
  return doc.payment === "privat" || doc.privateShare !== 0 || positionen.some(entnahme);
}

/**
 * GbR (#2540): Privateinlage und Privatanteil gehören dem gewählten Gesellschafter, je Buchung, die ein Privatkonto berührt:
 * der Beleg, wenn seine Zeilen eines berühren, die getrennt gebuchte Zahlung (#2147), wenn er privat bezahlt ist.
 */
export async function belegGesellschafter(
  tx: Tx,
  company: Awaited<ReturnType<typeof loadCompany>>,
  lines: readonly { account: string }[],
  zahlungPrivat: boolean,
  gewaehlt: number | undefined,
): Promise<{ beleg: number | null; zahlung: number | null }> {
  const beleg = gbrPrivatZeilen(company, lines);
  const zahlung = company.rechtsform === "gbr" && zahlungPrivat;
  const partner = await gbrPartnerWahl(tx, beleg || zahlung, gewaehlt);
  return { beleg: beleg ? partner : null, zahlung: zahlung ? partner : null };
}
