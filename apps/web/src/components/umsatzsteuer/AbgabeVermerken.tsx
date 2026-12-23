import { amountError, formatEuro, kz83LautProtokollPasst, parseEuro } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useId, useState, type FormEvent } from "react";
import { formatDate } from "../../lib/format.ts";
import { useHeute } from "../../lib/heute.ts";
import { useAction } from "../../lib/use-action.ts";
import { useSubmitCheck } from "../../lib/use-submit-check.ts";
import { fileVatReturnElsewhere } from "../../server/functions/vat.ts";
import { ConfirmDialog } from "../ConfirmDialog.tsx";
import { Field } from "../Field.tsx";
import { FilePicker } from "../FilePicker.tsx";
import { DatumFeld } from "../DatumFeld.tsx";
import { NoticeBanner } from "../NoticeBanner.tsx";

const BEZAHLT = "Schon außerhalb von Haben bezahlt";

/**
 * Mit den Angaben aus dem Übermittlungsprotokoll schreibt Haben eine extern abgegebene Voranmeldung wie nach einer Übermittlung über ERiC fest.
 * Bei einer berechneten Anmeldung nimmt Haben auch Kz 83 aus der gebuchten Steuer an, wie DATEV sie meldet (#2646).
 */
export function AbgabeVermerken({
  returnId,
  kz83,
  kz83WieGebucht,
  source,
  paidInPreviousBooks,
  blocked,
  onFiled,
}: {
  returnId: string;
  kz83: number;
  /** Kz 83 aus der gebuchten Steuer statt aus den Bemessungsgrundlagen in vollen Euro */
  kz83WieGebucht: number;
  source: "berechnet" | "manuell";
  /** Vorbelegung des Hakens: bei einer Berichtigung wie beim Vermerk der berichtigten Anmeldung */
  paidInPreviousBooks: boolean;
  blocked: boolean;
  onFiled: (paidInPreviousBooks: boolean) => void;
}) {
  const today = useHeute();
  const router = useRouter();
  const vermerken = useServerFn(fileVatReturnElsewhere);
  const action = useAction();
  const headingId = useId();
  const altHintId = useId();
  const [filedOn, setFiledOn] = useState(today);
  const [ticket, setTicket] = useState("");
  // Bewusst leer: abgetippt aus dem Protokoll, damit eine Abweichung auffällt
  const [zahllast, setZahllast] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [altBezahlt, setAltBezahlt] = useState(paidInPreviousBooks);
  const [confirming, setConfirming] = useState(false);
  const parsed = parseEuro(zahllast);
  // Trifft Kz 83 laut Protokoll die gebuchte Steuer, sagt die Bestätigung, welcher Wert gilt
  const rundung = parsed !== null && parsed !== kz83 && kz83LautProtokollPasst({ source, kz83 }, parsed, kz83WieGebucht) ? parsed - kz83 : 0;
  const gebuchtAnders = source === "berechnet" && kz83WieGebucht !== kz83;
  const ready = !blocked && filedOn !== "" && ticket.trim() !== "" && zahllast.trim() !== "" && parsed !== null && file !== null;
  const { form, error, check } = useSubmitCheck({
    filedOn: filedOn === "" ? "Wähle den Tag der Abgabe." : filedOn > today ? `Wähle einen Tag bis ${formatDate(today)}.` : null,
    ticket: ticket.trim() === "" ? "Trag das Transferticket aus dem Übermittlungsprotokoll ein." : null,
    zahllast: parsed === null || zahllast.trim() === "" ? amountError("Kz 83 laut Protokoll") : null,
    file: file ? null : "Wähle das Übermittlungsprotokoll.",
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (check() && ready) setConfirming(true);
  };

  const abgabeVermerken = () => {
    if (!ready || !file) return;
    void action.run(async () => {
      const form = new FormData();
      form.append("id", returnId);
      form.append("filedOn", filedOn);
      form.append("transferTicket", ticket.trim());
      form.append("kz83", String(parsed));
      form.append("protokoll", file);
      if (altBezahlt) form.append("paidInPreviousBooks", "1");
      const result = await vermerken({ data: form });
      if (!result.ok) throw new Error(result.message);
      onFiled(altBezahlt);
      await router.invalidate();
    });
  };

  return (
    <form ref={form} className="card" aria-labelledby={headingId} onSubmit={onSubmit} noValidate>
      <h2 id={headingId}>Außerhalb von Haben abgegeben</h2>
      <p className="small muted" style={{ margin: 0 }}>
        Hast du die Voranmeldung in Mein ELSTER oder einem anderen Programm abgegeben, trage hier die Angaben aus dem Übermittlungsprotokoll ein. Haben schreibt
        die Voranmeldung fest und markiert die Frist als erledigt. Offene Beträge erscheinen im Bankabgleich.
      </p>
      <Field label="Tag der Abgabe" error={error("filedOn")}>
        {(control) => <DatumFeld {...control} value={filedOn} max={today} onChange={(wert) => setFiledOn(wert)} required />}
      </Field>
      <Field label="Transferticket" error={error("ticket")}>
        {(control) => <input {...control} value={ticket} onChange={(event) => setTicket(event.target.value)} autoComplete="off" spellCheck={false} required />}
      </Field>
      <Field
        label="Kz 83 laut Protokoll"
        hint={
          gebuchtAnders ? (
            <>
              Laut Voranmeldung {formatEuro(kz83)}, aus der gebuchten Steuer {formatEuro(kz83WieGebucht)} (so meldet etwa DATEV). Einer der beiden muss es sein,
              sonst lehnt Haben den Vermerk ab.
            </>
          ) : (
            <>Muss der Voranmeldung entsprechen ({formatEuro(kz83)}), sonst lehnt Haben den Vermerk ab.</>
          )
        }
        error={error("zahllast")}
      >
        {(control) => <input {...control} inputMode="decimal" className="amount" value={zahllast} onChange={(event) => setZahllast(event.target.value)} />}
      </Field>
      <Field label="Übermittlungsprotokoll (PDF)" error={error("file")}>
        {(control) => <FilePicker {...control} accept="application/pdf,.pdf" onChange={(event) => setFile(event.target.files?.[0] ?? null)} required />}
      </Field>
      <div className="checkbox-hinted">
        <label className="checkbox">
          <input type="checkbox" checked={altBezahlt} onChange={(event) => setAltBezahlt(event.target.checked)} aria-describedby={altHintId} />
          {BEZAHLT}
        </label>
        <span id={altHintId} className="field-hint">
          Hast du schon gezahlt oder die Erstattung erhalten, kannst du den Haken mit und ohne übernommenes Journal setzen. Es entsteht kein offener Posten.
          Willst du die Zahlung im Bankabgleich zuordnen, lass den Haken frei. Haben schreibt ihn mit dem Vermerk fest.
        </span>
      </div>
      {blocked && <p className="small muted">Erst den Entwurf speichern; vermerkt wird die gespeicherte Anmeldung.</p>}
      <div className="actions">
        <button type="submit" className="btn" disabled={action.busy || blocked}>
          Abgabe vermerken
        </button>
      </div>
      <NoticeBanner notice={action.notice} />
      <ConfirmDialog
        open={confirming}
        title="Voranmeldung als abgegeben vermerken?"
        confirmLabel="Abgabe vermerken"
        // Auch bei geschlossenem Dialog ausgewertet; ein leeres Datum darf formatDate nicht erreichen
        facts={
          ready
            ? [
                { label: "Tag der Abgabe", value: formatDate(filedOn) },
                { label: "Transferticket", value: ticket.trim() },
                { label: "Kz 83", value: formatEuro(parsed ?? 0), strong: true },
                ...(altBezahlt ? [{ label: "Zahlung", value: BEZAHLT }] : []),
              ]
            : []
        }
        onConfirm={abgabeVermerken}
        onClose={() => setConfirming(false)}
      >
        {rundung !== 0 && (
          <p>
            Kz 83 laut Protokoll ist die gebuchte Steuer und weicht um {formatEuro(Math.abs(rundung))} von Haben ({formatEuro(kz83)}) ab. Haben übernimmt den
            Wert aus dem Protokoll als Rundung der Bemessungsgrundlagen.
          </p>
        )}
        <p>
          Haben schreibt die Voranmeldung fest. {altBezahlt && "Es entsteht kein offener Posten. "}Korrekturen sind nur über eine berichtigte Anmeldung möglich.
        </p>
      </ConfirmDialog>
    </form>
  );
}
