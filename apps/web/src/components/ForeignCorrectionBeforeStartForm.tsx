import { formatEuro, formatRate, kalenderjahr } from "@haben/core";
import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { formatDate } from "../lib/format.ts";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import { adoptKorrekturVorStartFn, type readForeignInvoice } from "../server/functions/fremdrechnung.ts";
import { replaceContactChoice, savedAsChoice } from "./ContactCombobox.tsx";
import { fieldNotes } from "./Field.tsx";
import { CustomerSection, FormMessages } from "./ForeignInvoiceParts.tsx";
import { Icon } from "./Icon.tsx";
import { NewContactDialog } from "./NewContactDialog.tsx";
import { ScrollTable } from "./ScrollTable.tsx";

type Read = Awaited<ReturnType<typeof readForeignInvoice>>;
type VorStart = NonNullable<Read["proposal"]["vorStart"]>;

/** Kennzahl der Voranmeldung je Steuersatz mit ihrem Namen im Formular */
const KENNZAHL: Record<number, { nummer: string; name: string }> = {
  1900: { nummer: "81", name: "Umsätze zu 19 %" },
  700: { nummer: "86", name: "Umsätze zu 7 %" },
};

/**
 * Storno oder Rechnungskorrektur aus dem Fremdsystem zu einer Rechnung vor dem Start in Haben (#2911): Die Rechnung steht in
 * den alten Büchern. War sie dort bezahlt, bucht Haben die Korrektur, und die Rückzahlung mindert die Steuer; sonst legt
 * Haben das Original nur im Archiv ab. Nummer, Datum und Beträge kommen aus der E-Rechnung und sind nicht änderbar.
 */
export function ForeignCorrectionBeforeStartForm({
  file,
  read,
  vorStart,
  postfach,
  onAdopted,
  onArchiviert,
  onClose,
}: {
  file: File;
  read: Read;
  vorStart: VorStart;
  /** Eintrag unter „Zu übernehmen“ (Postfach oder REST-API), aus dem die Datei kommt */
  postfach?: string;
  /** Statt zur Korrektur zu springen: etwa zur nächsten wartenden Datei unter „Zu übernehmen“ */
  onAdopted?: () => void;
  /** Das Original liegt im Archiv; die Dateiauswahl darüber hat ihre Arbeit getan */
  onArchiviert?: () => void;
  onClose: () => void;
}) {
  const p = read.proposal;
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [archiviert, setArchiviert] = useState(false);
  const [bezahlt, setBezahlt] = useState<boolean | null>(null);
  const [customers, setCustomers] = useState(read.customers);
  const [contactId, setContactId] = useState(p.contactId ?? "");
  const [newContactName, setNewContactName] = useState<string | null>(null);
  const pruefung = useSubmitCheck({
    bezahlt: bezahlt === null ? `Bitte angeben, ob die Rechnung ${vorStart.number} im alten Programm bezahlt war.` : null,
    kunde: bezahlt && !contactId ? "Bitte einen Kunden wählen oder neu anlegen." : null,
  });

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!pruefung.check()) return;
    const form = new FormData();
    form.set("file", file);
    form.set("korrektur", JSON.stringify({ ...(bezahlt ? { contactId } : {}), number: p.number, issueDate: p.issueDate, bezahlt }));
    if (postfach) form.set("postfach", postfach);
    setBusy(true);
    setError(null);
    try {
      const result = await adoptKorrekturVorStartFn({ data: form });
      setBusy(false);
      if (onAdopted) return onAdopted();
      if (result.status === "archiviert") {
        onArchiviert?.();
        return setArchiviert(true);
      }
      await router.navigate({ to: "/rechnungen/$id", params: { id: result.id } });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Die Korrektur konnte nicht übernommen werden.");
      setBusy(false);
    }
  }

  if (archiviert) return <Abgelegt vorStart={vorStart} issueDate={p.issueDate} voranmeldung={read.voranmeldung} onClose={onClose} />;

  return (
    <>
      <form
        ref={pruefung.form}
        noValidate
        onSubmit={(e) => void submit(e)}
        aria-label="Storno oder Korrektur vor dem Start"
        style={{ display: "flex", flexDirection: "column" }}
      >
        <FormMessages warnings={p.warnings} error={error} />
        <Lage vorStart={vorStart} number={p.number} issueDate={p.issueDate} />
        {!vorStart.problem && (
          <BezahltFrage
            vorStart={vorStart}
            issueDate={p.issueDate}
            voranmeldung={read.voranmeldung}
            bezahlt={bezahlt}
            onBezahlt={setBezahlt}
            error={pruefung.error("bezahlt")}
          />
        )}
        {bezahlt && !vorStart.problem && (
          <CustomerSection
            proposal={p}
            customers={customers}
            contactId={contactId}
            error={pruefung.error("kunde")}
            onContactId={setContactId}
            onNewContact={setNewContactName}
            onContactSaved={(saved) => setCustomers((list) => replaceContactChoice(list, saved, "kunde"))}
          />
        )}
        <div className="actions form-footer">
          <button type="button" className="btn" onClick={onClose}>
            Abbrechen
          </button>
          {!vorStart.problem && (
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {bezahlt === null ? "Weiter" : bezahlt ? "Storno oder Korrektur übernehmen" : "Im Archiv ablegen"}
            </button>
          )}
        </div>
      </form>
      <NewContactDialog
        rolle="kunde"
        name={newContactName}
        onSaved={(saved) => {
          setCustomers((list) => [...list.filter((c) => c.id !== saved.id), savedAsChoice(saved)]);
          setContactId(saved.id);
        }}
        onPickExisting={setContactId}
        onClose={() => setNewContactName(null)}
      />
    </>
  );
}

/** Was die Datei ist und, wenn etwas gegen die Übernahme spricht, warum; mit den Angaben aus der E-Rechnung */
function Lage({ vorStart, number, issueDate }: { vorStart: VorStart; number: string; issueDate: string }) {
  return (
    <div className="form-section">
      {vorStart.problem ? (
        <div className="banner banner-danger" role="alert">
          <Icon name="alert" />
          <span>{vorStart.problem}</span>
        </div>
      ) : (
        <div className="banner banner-info">
          <Icon name="info" />
          <span>
            Die Datei mindert die Rechnung {vorStart.number}
            {vorStart.issueDate ? ` vom ${formatDate(vorStart.issueDate)}` : ""}. Diese Rechnung liegt vor dem Start in Haben
            {vorStart.start ? ` (${formatDate(vorStart.start)})` : ""} und steht in den Büchern des alten Programms. Nummer und PDF bleiben, wie sie sind.
          </span>
        </div>
      )}
      <dl style={{ margin: 0, display: "grid", gridTemplateColumns: "max-content 1fr", gap: "4px 16px" }}>
        <dt className="muted">Nummer</dt>
        <dd style={{ margin: 0 }}>{number}</dd>
        <dt className="muted">Datum</dt>
        <dd style={{ margin: 0 }}>{formatDate(issueDate)}</dd>
        <dt className="muted">Betrag laut Datei</dt>
        <dd style={{ margin: 0 }}>{formatEuro(vorStart.gross)}</dd>
        {vorStart.behandlung === "kleinunternehmer" && (
          <>
            <dt className="muted">Steuer</dt>
            <dd style={{ margin: 0 }}>nach § 19 UStG, wie die Rechnung</dd>
          </>
        )}
      </dl>
    </div>
  );
}

/** Die Frage nach der Zahlung im alten Programm; bei „Nein“ und Soll darunter, was von Hand bleibt */
function BezahltFrage({
  vorStart,
  issueDate,
  voranmeldung,
  bezahlt,
  onBezahlt,
  error,
}: {
  vorStart: VorStart;
  issueDate: string;
  voranmeldung: string | null;
  bezahlt: boolean | null;
  onBezahlt: (bezahlt: boolean) => void;
  error: string | undefined;
}) {
  const name = useId();
  const notes = fieldNotes(name, { hint: undefined, error, describedBy: undefined, announceError: false, announceHint: false });
  return (
    <section className="form-section" aria-labelledby="korrektur-bezahlt">
      <h2 id="korrektur-bezahlt">Rechnung im alten Programm</h2>
      {/* Ohne die Klasse `field` von FieldGroup: Deren Regeln für Eingaben gelten nicht für Optionsfelder mit Hinweis */}
      <fieldset className="choice-group" aria-invalid={notes.invalid} aria-describedby={notes.describedBy}>
        <legend>War die Rechnung {vorStart.number} im alten Programm bezahlt?</legend>
        <Wahl
          name={name}
          value="ja"
          checked={bezahlt === true}
          onChange={() => onBezahlt(true)}
          fehler={error !== undefined}
          label="Ja, bezahlt"
          hint="Haben bucht die Korrektur. Die Rückzahlung an den Kunden ordnest du ihr im Bankabgleich zu; erst sie mindert die Umsatzsteuer."
        />
        <Wahl
          name={name}
          value="nein"
          checked={bezahlt === false}
          onChange={() => onBezahlt(false)}
          label="Nein, noch offen"
          hint="Haben bucht nichts und legt das Original im Archiv ab. Die offene Forderung buchst du im alten Programm aus."
        />
        {notes.elements}
      </fieldset>
      {/* Steht bereit, damit der Hinweis bei „Nein“ angesagt wird (DESIGN.md › Felder) */}
      <div aria-live="polite">{bezahlt === false && <UnbezahltSchritte vorStart={vorStart} issueDate={issueDate} voranmeldung={voranmeldung} />}</div>
    </section>
  );
}

/** Nach dem Ablegen: was geschehen ist, der Weg ins Archiv und bei Soll, was von Hand bleibt. Der Fokus geht auf die Meldung. */
function Abgelegt({ vorStart, issueDate, voranmeldung, onClose }: { vorStart: VorStart; issueDate: string; voranmeldung: string | null; onClose: () => void }) {
  const meldung = useRef<HTMLDivElement>(null);
  useEffect(() => meldung.current?.focus(), []);
  const jahr = kalenderjahr(issueDate);
  return (
    <>
      <div className="form-section">
        <div ref={meldung} tabIndex={-1} className="banner banner-ok" role="status">
          <Icon name="check" />
          <span>
            Das Original liegt im Archiv unter „Sonstiges“ {jahr}. Gebucht ist nichts.{" "}
            <Link to="/archiv" search={{ ansicht: "dateien", jahr }}>
              Im Archiv öffnen
            </Link>
          </span>
        </div>
        <UnbezahltSchritte vorStart={vorStart} issueDate={issueDate} voranmeldung={voranmeldung} />
      </div>
      <div className="actions form-footer">
        <button type="button" className="btn" onClick={onClose}>
          Schließen
        </button>
      </div>
    </>
  );
}

function Wahl({
  name,
  value,
  checked,
  onChange,
  fehler = false,
  label,
  hint,
}: {
  name: string;
  value: string;
  checked: boolean;
  onChange: () => void;
  /** Die erste Option trägt den Fehler der Gruppe und bekommt beim Prüfen den Fokus (wie in `Optionsfelder`) */
  fehler?: boolean;
  label: string;
  hint: string;
}) {
  const hintId = `${name}-${value}-hint`;
  return (
    <div className="checkbox-hinted">
      <label className="checkbox">
        <input
          type="radio"
          name={name}
          value={value}
          checked={checked}
          onChange={onChange}
          aria-describedby={fehler ? `${name}-error ${hintId}` : hintId}
          aria-invalid={fehler || undefined}
        />
        <span>{label}</span>
      </label>
      <span id={hintId} className="field-hint">
        {hint}
      </span>
    </div>
  );
}

/**
 * Bei Soll mindert die unbezahlte Korrektur die Steuer im Zeitraum ihres Datums, ohne Buchung in Haben: Um die Minderung ändert
 * man die berechneten Werte der Voranmeldung über „Werte von Hand ändern“, die ganze Kennzahl ersetzt (Entscheidung in #2911).
 */
function UnbezahltSchritte({ vorStart, issueDate, voranmeldung }: { vorStart: VorStart; issueDate: string; voranmeldung: string | null }) {
  if (vorStart.versteuerung !== "soll" || vorStart.minderung.length === 0) return null;
  const jahr = kalenderjahr(issueDate);
  return (
    <div className="banner banner-warn">
      <Icon name="alert" />
      <div className="stack" style={{ gap: 8 }}>
        <span>
          Bei Soll-Versteuerung mindert die Korrektur die Umsatzsteuer {voranmeldung ? `der Voranmeldung ${voranmeldung}` : `des Jahres ${jahr}`}. Haben bucht
          sie nicht
          {voranmeldung ? <>: Ändere dort über „Werte von Hand ändern“ die berechneten Werte um diese Beträge.</> : "."} Die Umsatzsteuererklärung {jahr}{" "}
          rechnet Haben aus den Buchungen, ohne diese Minderung: Gib sie mit der Minderung über Mein ELSTER ab und vermerke die Abgabe in Haben.
        </span>
        <ScrollTable className="report-table" aria-label="Minderung je Kennzahl">
          <thead>
            <tr>
              <th scope="col">Kennzahl</th>
              <th scope="col" className="num">
                Bemessungsgrundlage
              </th>
              <th scope="col" className="num">
                Steuer
              </th>
            </tr>
          </thead>
          <tbody>
            {vorStart.minderung.map((t) => (
              <tr key={t.rate}>
                <td>
                  {KENNZAHL[t.rate] ? (
                    <>
                      <span className="mono">{KENNZAHL[t.rate]!.nummer}</span> {KENNZAHL[t.rate]!.name}
                    </>
                  ) : (
                    `Umsätze zu ${formatRate(t.rate)}`
                  )}
                </td>
                <td className="num amount">{formatEuro(t.net)}</td>
                <td className="num amount">{formatEuro(t.tax)}</td>
              </tr>
            ))}
          </tbody>
        </ScrollTable>
      </div>
    </div>
  );
}
