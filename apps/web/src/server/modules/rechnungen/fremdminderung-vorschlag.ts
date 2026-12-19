import type { IncomingInvoice } from "@haben/dokumente";
import type { Company } from "../stammdaten/index.ts";
import { correctionProposal } from "./fremdkorrektur-uebernommen.ts";
import { korrekturVorStartVorschlag, type StartInHaben } from "./fremdkorrektur-vor-start.ts";
import { cancellationProposal } from "./fremdstorno.ts";
import { isCancellation } from "./fremdstorno-pruefung.ts";

/*
 * Was beim Einlesen einer Minderung aus dem Fremdsystem (Storno, Korrektur mit negativem Betrag) zu ihr passt: das Storno
 * einer übernommenen Rechnung (#1900), wenn die Datei sie ganz aufhebt, sonst ihre Korrektur (#3108); ohne übernommene
 * Rechnung die Korrektur zu einer Rechnung vor dem Start in Haben (#2911). Passt keins, sagt ein Hinweis, warum Haben sie
 * hier nicht übernimmt.
 */

export type MinderungVorschlag = {
  cancels: Awaited<ReturnType<typeof cancellationProposal>>;
  korrigiert: Awaited<ReturnType<typeof correctionProposal>>;
  vorStart: Awaited<ReturnType<typeof korrekturVorStartVorschlag>>;
  warning: string | null;
};

/**
 * `startInHaben` fehlt beim Einliefern über die REST-API: Dort entscheidet erst das Formular unter „Zu übernehmen“, das die
 * Datei noch einmal einliest.
 */
export async function minderungVorschlag(xml: IncomingInvoice, company: Company, startInHaben?: StartInHaben): Promise<MinderungVorschlag> {
  const keins = { cancels: null, korrigiert: null, vorStart: null, warning: null };
  if (!isCancellation(xml)) return keins;
  const cancels = await cancellationProposal(xml);
  if (cancels) return { ...keins, cancels };
  const korrigiert = await correctionProposal(xml);
  if (korrigiert) return { ...keins, korrigiert };
  const vorStart = startInHaben ? await korrekturVorStartVorschlag(xml, company, startInHaben) : null;
  if (vorStart) return { ...keins, vorStart };
  const refs = xml.precedingInvoices ?? [];
  return {
    ...keins,
    warning:
      refs.length > 0
        ? `Das ist ein Storno oder eine Korrektur zu ${refs.map((ref) => ref.number).join(", ")}; eine solche Rechnung aus dem Fremdsystem gibt es in Haben nicht. Ob Haben sie als Korrektur zu einer Rechnung vor dem Start übernimmt, zeigt das Formular unter „Zu übernehmen“.`
        : "Das ist ein Storno oder eine Korrektur ohne Bezug auf eine Rechnung (BT-25); Haben übernimmt hier nur Rechnungen, Stornos übernommener Rechnungen und Korrekturen zu Rechnungen vor dem Start.",
  };
}
