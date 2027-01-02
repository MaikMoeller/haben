import { belegartWorte, formatEuro } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { formatDate } from "../lib/format.ts";
import { Icon } from "./Icon.tsx";
import { adoptForeignCancellationFn, type readForeignInvoice } from "../server/functions/fremdrechnung.ts";
import { nachPruefung } from "../lib/felder-pruefen.ts";
import { ForeignBookingPreview } from "./ForeignBookingPreview.tsx";
import { DateiAngaben, FehlerBanner, UebernahmeRueckfrage, Warnungen, FormFooter } from "./ForeignInvoiceParts.tsx";

type Proposal = Awaited<ReturnType<typeof readForeignInvoice>>["proposal"];

/**
 * Storno einer übernommenen Rechnung aus dem Fremdsystem (#1900): Die E-Rechnung bezieht sich mit BT-25 auf die Rechnung.
 * Nummer, Datum und Beträge kommen aus der Datei und sind nicht änderbar; der Server prüft sie gegen die Rechnung.
 */
export function ForeignCancellationForm({
  file,
  proposal,
  cancels,
  postfach,
  onAdopted,
  onClose,
}: {
  file: File;
  proposal: Proposal;
  cancels: NonNullable<Proposal["cancels"]>;
  /** Eintrag unter „Zu übernehmen“ (Postfach oder REST-API), aus dem die Datei kommt */
  postfach?: string;
  /** Statt zum Storno zu springen: etwa zur nächsten wartenden Datei unter „Zu übernehmen“ */
  onAdopted?: () => void;
  onClose: () => void;
}) {
  const { error, busy, adopt } = useStornoUebernahme({ file, proposal, cancels, postfach, onAdopted });
  const [frage, setFrage] = useState(false);
  const { wort } = belegartWorte(cancels.documentType);
  const gross = proposal.taxes.reduce((sum, t) => sum + t.net + t.tax, proposal.rounding);
  function submit(event: React.FormEvent) {
    event.preventDefault();
    setFrage(true);
  }

  return (
    <form noValidate onSubmit={nachPruefung(submit)} aria-label="Storno aus dem Fremdsystem" style={{ display: "flex", flexDirection: "column" }}>
      <div className="form-section">
        <Warnungen texte={[...proposal.warnings, ...(cancels.problem ? [cancels.problem] : [])]} />
        <div className="banner banner-info" role="status">
          <Icon name="info" />
          <span>
            Die Datei storniert die {wort} {cancels.number} vom {formatDate(cancels.issueDate)} über {formatEuro(cancels.gross)}
            {cancels.contactName ? ` an ${cancels.contactName}` : ""}. Haben bucht das Storno zu seinem Datum; Nummer und Original bleiben wie im Fremdsystem.
          </span>
        </div>
        <FehlerBanner text={error} />
        <DateiAngaben
          angaben={[
            { name: "Nummer des Stornos", wert: proposal.number },
            { name: "Datum", wert: formatDate(proposal.issueDate) },
            ...(proposal.rounding === 0 ? [] : [{ name: "Rundungsbetrag (BT-114)", wert: formatEuro(proposal.rounding), betrag: true }]),
            { name: "Betrag laut Datei", wert: formatEuro(gross), betrag: true },
          ]}
        />
      </div>
      <ForeignBookingPreview file={file} art="storno" angaben={{ invoiceId: cancels.invoiceId, number: proposal.number, issueDate: proposal.issueDate }} />
      <FormFooter aktion={busy ? "Übernehme …" : "Storno übernehmen"} busy={busy} onClose={onClose} />
      <UebernahmeRueckfrage
        open={frage}
        title={`Storno ${proposal.number} übernehmen?`}
        confirmLabel="Storno übernehmen"
        facts={[
          { label: "Nummer", value: proposal.number },
          { label: `Zur ${wort}`, value: cancels.number },
          ...(cancels.contactName ? [{ label: "Kunde", value: cancels.contactName }] : []),
          // Bei einer ohne Rundungsbetrag übernommenen Rechnung bucht Haben weniger, als die Datei nennt
          { label: proposal.rounding ? "Betrag laut Datei" : "Betrag", value: formatEuro(gross), strong: true },
        ]}
        onConfirm={() => void adopt()}
        onClose={() => setFrage(false)}
      />
    </form>
  );
}

/** Absenden an den Server: danach zum Storno oder zur nächsten wartenden Datei */
function useStornoUebernahme({
  file,
  proposal,
  cancels,
  postfach,
  onAdopted,
}: {
  file: File;
  proposal: Proposal;
  cancels: NonNullable<Proposal["cancels"]>;
  postfach?: string | undefined;
  onAdopted?: (() => void) | undefined;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function adopt() {
    const form = new FormData();
    form.set("file", file);
    form.set("storno", JSON.stringify({ invoiceId: cancels.invoiceId, number: proposal.number, issueDate: proposal.issueDate }));
    if (postfach) form.set("postfach", postfach);
    setBusy(true);
    setError(null);
    try {
      const { id } = await adoptForeignCancellationFn({ data: form });
      if (onAdopted) {
        setBusy(false);
        onAdopted();
        return;
      }
      await router.navigate({ to: "/rechnungen/$id", params: { id } });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Das Storno konnte nicht übernommen werden.");
      setBusy(false);
    }
  }

  return { error, busy, adopt };
}
