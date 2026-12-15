import { correctionBalance, formatCurrency } from "@haben/core";
import { Icon } from "./Icon.tsx";
import type { InvoiceEditorModel } from "./use-invoice-editor.ts";

type BalanceEditor = Pick<InvoiceEditorModel, "corrects" | "correctionBasis" | "currencyCode" | "keptDeductions" | "previewGross" | "previewNet">;

/** Der Rechnungsbetrag nach Abzug der Abschläge und aller Korrekturen. Zahlungen ändern nur den offenen Posten. */
export function InvoiceCorrectionBalance({ editor }: { editor: BalanceEditor }) {
  const { corrects, correctionBasis, currencyCode, keptDeductions, previewGross, previewNet } = editor;
  const schluss = corrects?.finalInvoiceGross;
  if (schluss == null || !correctionBasis) return null;
  const rest = correctionBalance(correctionBasis, { net: previewNet, gross: previewGross }, currencyCode);
  const geld = (betrag: number) => formatCurrency(betrag, currencyCode);
  return (
    <>
      {keptDeductions.length > 0 && (
        <div className="banner banner-info" role="status">
          <Icon name="info" />
          <span>
            Dieser ältere Entwurf rechnet die Abschläge wieder hinzu. Lege die Korrektur von der Schlussrechnung aus neu an, wenn du nur einzelne Leistungen
            mindern möchtest.
          </span>
        </div>
      )}
      <table className="summen-tabelle" aria-label="Stand der Schlussrechnung in Bruttobeträgen">
        <tbody>
          <tr>
            <th scope="row">Schlussrechnung nach Abschlägen (brutto)</th>
            <td className="num">{geld(schluss)}</td>
          </tr>
          <tr>
            <th scope="row">Bisherige Korrekturen</th>
            <td className="num">{geld(rest.previousGross - schluss)}</td>
          </tr>
          <tr>
            <th scope="row">Diese Korrektur</th>
            <td className="num">{geld(previewGross)}</td>
          </tr>
          <tr className="summen-gesamt">
            <th scope="row">Verbleibender Rechnungsbetrag</th>
            <td className={rest.gross < 0 ? "num betrag-negativ" : "num"}>{geld(rest.gross)}</td>
          </tr>
        </tbody>
      </table>
      <div role="status" aria-atomic="true" className="field-error">
        {rest.problem && `${rest.problem}. Passe die Positionen an.`}
      </div>
    </>
  );
}
