import { belegartWorte, formatEuro, formatRate } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { formatDate } from "../lib/format.ts";
import { nachPruefung } from "../lib/felder-pruefen.ts";
import { adoptForeignCorrectionFn, type readForeignInvoice } from "../server/functions/fremdrechnung.ts";
import { ForeignBookingPreview } from "./ForeignBookingPreview.tsx";
import { DateiAngaben, FehlerBanner, UebernahmeRueckfrage, Warnungen, FormFooter } from "./ForeignInvoiceParts.tsx";
import { Icon } from "./Icon.tsx";

type Proposal = Awaited<ReturnType<typeof readForeignInvoice>>["proposal"];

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
  const { wort } = belegartWorte(korrigiert.documentType);

  const [frage, setFrage] = useState(false);
  const gross = proposal.taxes.reduce((sum, t) => sum + t.net + t.tax, proposal.rounding);
  const folge = korrigiert.hebtAuf
    ? `${proposal.number} hebt den Rest der ${wort} ${korrigiert.number} auf. Haben verrechnet die ${wort} mit ihren Korrekturen; sie gilt dann als aufgehoben.`
    : null;

  async function adopt() {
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

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setFrage(true);
  }

  return (
    <form noValidate onSubmit={nachPruefung(submit)} aria-label="Korrektur aus dem Fremdsystem" style={{ display: "flex", flexDirection: "column" }}>
      <div className="form-section">
        <Warnungen texte={[...proposal.warnings, ...(korrigiert.problem ? [korrigiert.problem] : [])]} />
        <div className="banner banner-info" role="status">
          <Icon name="info" />
          <span>
            Die Datei korrigiert die {wort} {korrigiert.number} vom {formatDate(korrigiert.issueDate)} über {formatEuro(korrigiert.gross)}
            {korrigiert.contactName ? ` an ${korrigiert.contactName}` : ""}. Haben bucht die Korrektur zu ihrem Datum wie eine eigene; Nummer und Original
            bleiben wie im Fremdsystem.
          </span>
        </div>
        {folge && (
          <div className="banner banner-info" role="status">
            <Icon name="info" />
            <span>{folge}</span>
          </div>
        )}
        <FehlerBanner text={error} />
        <DateiAngaben
          angaben={[
            { name: "Nummer der Korrektur", wert: proposal.number },
            { name: "Datum", wert: formatDate(proposal.issueDate) },
            ...proposal.taxes.flatMap((t) => [
              { name: `Netto ${formatRate(t.rate)}`, wert: formatEuro(t.net), betrag: true },
              { name: `Steuer ${formatRate(t.rate)}`, wert: formatEuro(t.tax), betrag: true },
            ]),
            ...(proposal.rounding === 0 ? [] : [{ name: "Rundungsbetrag (BT-114)", wert: formatEuro(proposal.rounding), betrag: true }]),
            { name: `${wort} bisher`, wert: formatEuro(korrigiert.vorher), betrag: true },
            { name: `${wort} danach`, wert: formatEuro(korrigiert.danach), betrag: true },
          ]}
        />
      </div>
      <ForeignBookingPreview
        file={file}
        art="korrektur"
        angaben={{ invoiceId: korrigiert.invoiceId, number: proposal.number, issueDate: proposal.issueDate }}
      />
      <FormFooter aktion={busy ? "Übernehme …" : "Korrektur übernehmen"} busy={busy} onClose={onClose} />
      <UebernahmeRueckfrage
        open={frage}
        title={`Korrektur ${proposal.number} übernehmen?`}
        confirmLabel="Korrektur übernehmen"
        folge={folge}
        facts={[
          { label: "Nummer", value: proposal.number },
          { label: `Zur ${wort}`, value: korrigiert.number },
          ...(korrigiert.contactName ? [{ label: "Kunde", value: korrigiert.contactName }] : []),
          { label: "Betrag", value: formatEuro(gross), strong: true },
        ]}
        onConfirm={() => void adopt()}
        onClose={() => setFrage(false)}
      />
    </form>
  );
}
