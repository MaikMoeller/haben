import {
  isEinzelunternehmen,
  STEUERARTEN,
  steuerartenFor,
  steuerGruppe,
  VORAUSZAHLUNGS_ARTEN,
  vorauszahlungsPosten,
  type LiquiditaetsPosten,
  type VorauszahlungsArt,
} from "@haben/core";
import { letzteVorauszahlungen } from "../bank/index.ts";
import type { Kontext } from "./kontext.ts";

/*
 * Ertragsteuer-Vorauszahlungen (#1381). Haben speichert keine Bescheidbeträge; Vorschlag bis zu einer Eingabe laut Bescheid:
 * die letzte im Bankabgleich zugeordnete Zahlung je Steuerart fortschreiben (erwartet). Ohne Zahlung fehlt die Steuerart;
 * eine Steuer schätzt Haben nicht (#2739), für die Einkommensteuer sagt das ein Hinweis auf der Seite. Im Einzelunternehmen sind Einkommensteuer, Soli und Kirchensteuer privat (§ 12 Nr. 3 EStG):
 * Sie stehen trotzdem als Abfluss, weil sie meist vom Geschäftskonto gehen, und tragen „privat“. Ein Termin nach der
 * letzten Zahlung, der vor heute lag und nicht gezahlt ist, bleibt als überfällig stehen (liquiditaet-steuern.ts).
 */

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
  const zahlungen = (await letzteVorauszahlungen(k.heute)).filter((z) => arten.includes(z.art));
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
