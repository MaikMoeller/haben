import { formatEuro, formatRate } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { formatDate } from "../lib/format.ts";
import { nachPruefung } from "../lib/felder-pruefen.ts";
import { adoptForeignCorrectionFn, type readForeignInvoice } from "../server/functions/fremdrechnung.ts";
import { Icon } from "./Icon.tsx";

type Proposal = Awaited<ReturnType<typeof readForeignInvoice>>["proposal"];

const zeile = { margin: 0 } as const;

/**
 * Korrektur einer übernommenen Rechnung aus dem Fremdsystem (#3108): Die E-Rechnung bezieht sich mit BT-25 auf die
 * Rechnung und mindert sie teilweise. Nummer, Datum und Beträge kommen aus der Datei und sind nicht änderbar; der Server
 * prüft sie gegen die Rechnung und ihre Korrekturen. Übernommen wird nur mit diesem Klick, nie gesammelt.
 */
export function ForeignCorrectionForm({
  file,
  proposal,
  korrigiert,
  postfach,
  onAdopted,
  onClose,
}: {
  file: File;
  proposal: Proposal;
  korrigiert: NonNullable<Proposal["korrigiert"]>;
  /** Eintrag unter „Zu übernehmen“ (Postfach oder REST-API), aus dem die Datei kommt */
  postfach?: string;
  /** Statt zur Korrektur zu springen: etwa zur nächsten wartenden Datei unter „Zu übernehmen“ */
  onAdopted?: () => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const form = new FormData();
    form.set("file", file);
    form.set("korrektur", JSON.stringify({ invoiceId: korrigiert.invoiceId, number: proposal.number, issueDate: proposal.issueDate }));
    if (postfach) form.set("postfach", postfach);
    setBusy(true);
    setError(null);
    try {
      const { id } = await adoptForeignCorrectionFn({ data: form });
      if (onAdopted) {
        setBusy(false);
        onAdopted();
        return;
      }
      await router.navigate({ to: "/rechnungen/$id", params: { id } });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Die Korrektur konnte nicht übernommen werden.");
      setBusy(false);
    }
  }

  return (
    <form
      noValidate
      onSubmit={nachPruefung((e) => void submit(e))}
      aria-label="Korrektur aus dem Fremdsystem"
      style={{ display: "flex", flexDirection: "column" }}
    >
      <div className="form-section">
        {[...proposal.warnings, ...(korrigiert.problem ? [korrigiert.problem] : [])].map((w) => (
          <div key={w} className="banner banner-warn" role="status">
            <Icon name="alert" />
            <span>{w}</span>
          </div>
        ))}
        <div className="banner banner-info" role="status">
          <Icon name="info" />
          <span>
            Die Datei korrigiert die Rechnung {korrigiert.number} vom {formatDate(korrigiert.issueDate)} über {formatEuro(korrigiert.gross)}
            {korrigiert.contactName ? ` an ${korrigiert.contactName}` : ""}. Haben bucht die Korrektur zu ihrem Datum wie eine eigene; Nummer und PDF bleiben
            wie im Fremdsystem.
          </span>
        </div>
        {error && (
          <div className="banner banner-danger" role="alert">
            {error}
          </div>
        )}
        <dl style={{ margin: 0, display: "grid", gridTemplateColumns: "max-content 1fr", gap: "4px 16px" }}>
          <dt className="muted">Nummer der Korrektur</dt>
          <dd style={zeile}>{proposal.number}</dd>
          <dt className="muted">Datum</dt>
          <dd style={zeile}>{formatDate(proposal.issueDate)}</dd>
          {proposal.taxes.map((t) => (
            <Satz key={t.rate} rate={t.rate} net={t.net} tax={t.tax} />
          ))}
          <dt className="muted">Rechnung bisher</dt>
          <dd style={zeile} className="amount">
            {formatEuro(korrigiert.vorher)}
          </dd>
          <dt className="muted">Rechnung danach</dt>
          <dd style={zeile} className="amount">
            {formatEuro(korrigiert.danach)}
          </dd>
        </dl>
      </div>
      <div className="actions form-footer">
        <button type="button" className="btn" onClick={onClose}>
          Abbrechen
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          Korrektur übernehmen
        </button>
      </div>
    </form>
  );
}

/** Netto und Steuer eines Satzes laut Datei */
function Satz({ rate, net, tax }: { rate: number; net: number; tax: number }) {
  return (
    <>
      <dt className="muted">Netto {formatRate(rate)}</dt>
      <dd style={zeile} className="amount">
        {formatEuro(net)}
      </dd>
      <dt className="muted">Steuer {formatRate(rate)}</dt>
      <dd style={zeile} className="amount">
        {formatEuro(tax)}
      </dd>
    </>
  );
}
