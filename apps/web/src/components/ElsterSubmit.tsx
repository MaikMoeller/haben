import { Link } from "@tanstack/react-router";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { formatDate } from "../lib/format.ts";
import { submitKind, type ElsterKind } from "../lib/elster.ts";
import type { Notice } from "../lib/use-action.ts";
import { Icon } from "./Icon.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { ConfirmDialog, type ConfirmFact } from "./ConfirmDialog.tsx";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import { Field } from "./Field.tsx";
import { EinklappAbschnitt, type Aufklappen } from "./firma/EinklappAbschnitt.tsx";
import { NewTabLink } from "./NewTabLink.tsx";

/** Was eine Seite über ERiC und das Zertifikat aus dem Loader mitbringt */
export interface ElsterSetup {
  certificate: { filename: string; validUntil?: string | null } | null;
  herstellerIdConfigured: boolean;
  mode: string;
}

export function CertificateStatus({ certificate }: { certificate: ElsterSetup["certificate"] }) {
  return (
    <div style={{ display: "flex", gap: 12, alignItems: "center", padding: "12px 14px", background: "var(--ground)", borderRadius: 10 }}>
      <Icon name={certificate ? "check" : "alert"} />
      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontWeight: 500 }}>{certificate ? "Zertifikat hinterlegt" : "Kein Zertifikat hinterlegt"}</span>
        <span className="small muted">
          {certificate ? (
            <>
              {certificate.filename}
              {certificate.validUntil ? ` · gültig bis ${formatDate(certificate.validUntil)}` : ""}
            </>
          ) : (
            <Link to="/einstellungen" search={{ bereich: "elster" }}>
              In den Einstellungen hochladen
            </Link>
          )}
        </span>
      </div>
    </div>
  );
}

/** Test-Schalter; echt geht nur mit ERiC und Hersteller-ID und solange `lockedHint` nichts anderes sagt */
export function TestOnlyToggle({
  setup,
  testOnly,
  lockedHint,
  onChange,
}: {
  setup: ElsterSetup;
  testOnly: boolean;
  lockedHint?: string;
  onChange: (testOnly: boolean) => void;
}) {
  const canSendLive = setup.herstellerIdConfigured && !lockedHint;
  const hintId = useId();
  const box = (
    <label className="checkbox">
      <input
        type="checkbox"
        checked={testOnly || !canSendLive}
        onChange={(e) => onChange(e.target.checked)}
        disabled={!canSendLive}
        aria-describedby={canSendLive ? undefined : hintId}
      />
      Nur Testübermittlung
    </label>
  );
  // Der Grund, warum nur testweise geht, steht außerhalb des Labels und gehört per aria-describedby zum Kästchen (DESIGN.md)
  return canSendLive ? (
    box
  ) : (
    <div className="checkbox-hinted">
      {box}
      {/* Mit ERiC, aber ohne Hersteller-ID gibt es den Schalter nicht (`sendeStand`); ohne Sperrgrund fehlt also ERiC */}
      <span id={hintId} className="field-hint">
        {lockedHint ?? "Echtübermittlung erst mit eingerichtetem ERiC (Einstellungen) und eigener Hersteller-ID."}
      </span>
    </div>
  );
}

/**
 * Wie weit das Senden über ERiC eingerichtet ist; danach richten sich die Sendekarte (#2114) und der Abruf von Postfach
 * und Belegen von ELSTER (#2156)
 */
export type SendeStand = "ohne-eric" | "ohne-hersteller-id" | "ohne-zertifikat" | "bereit";

export function sendeStand(setup: ElsterSetup): SendeStand {
  if (setup.mode === "simuliert") return "ohne-eric";
  if (!setup.herstellerIdConfigured) return "ohne-hersteller-id";
  return setup.certificate ? "bereit" : "ohne-zertifikat";
}

interface ElsterSubmitProps {
  setup: ElsterSetup;
  title: string;
  className?: string;
  ready: boolean;
  busy: boolean;
  notice?: Notice;
  lockedHint?: string;
  /** Frage im Bestätigungsdialog vor der Echtübermittlung, mit dem Objekt */
  confirmTitle: string;
  /** Die Folgen, bei ELSTER samt dem Hinweis auf die verbindliche Übermittlung */
  confirmText: string;
  confirmLabel?: string;
  confirmDanger?: boolean;
  /** Was gesendet wird: Steuerart oder Meldung, Zeitraum, Zahllast, soweit es sie gibt */
  confirmFacts?: readonly ConfirmFact[];
  footer: ReactNode;
  /**
   * Prüft Angaben außerhalb des Kastens beim Druck auf „Nur prüfen“ oder „Senden“, statt `ready` zu sperren (DESIGN.md,
   * Gesperrte Knöpfe); false bricht ab, Meldung und Fokus setzt sie selbst (`useSubmitCheck`)
   */
  pruefen?: () => boolean;
  onSubmit: (kind: ElsterKind, pin?: string) => Promise<unknown>;
  /** Ohne ERiC: ob der Abschnitt offen steht, wenn die Seite das hält, weil sie das Formular nach dem Speichern neu aufbaut */
  aufgeklappt?: Aufklappen;
}

/**
 * Prüfen, testweise oder echt senden über ELSTER, je nach Einrichtung (#2114):
 * - ohne ERiC eingeklappt „Über ERiC senden · nicht eingerichtet“, darin das simulierte Prüfen und Senden;
 * - mit ERiC, aber ohne eigene Hersteller-ID nur ein Satz: ERiC nimmt dann nicht einmal eine Prüfung an;
 * - ohne Zertifikat „Nur prüfen“, PIN, Test-Schalter und Sendeknopf fehlen;
 * - sonst PIN, Test-Schalter und Zweiklick vor der Echtsendung.
 * `busy` und die Meldung führt die Seite, damit sie auch das Speichern davor abdecken.
 */
export function ElsterSubmit(props: ElsterSubmitProps) {
  const stand = sendeStand(props.setup);
  if (stand === "ohne-eric") return <OhneEric {...props} />;
  if (stand === "ohne-hersteller-id") return <OhneHerstellerId title={props.title} notice={props.notice ?? null} />;
  return <SendeFormular {...props} nurPruefen={stand === "ohne-zertifikat"} />;
}

const EINSTELLUNGEN_ELSTER = { to: "/einstellungen", search: { bereich: "elster" } } as const;
/** Die Hersteller-ID steht in der Umgebung (`ELSTER_HERSTELLER_ID`), nicht in den Einstellungen: der Weg dorthin steht in der Anleitung */
export const HERSTELLER_ID_DOCS = "https://haben.app/einrichtung-elster.html#hersteller-id-beantragen";

/** Ohne ERiC: zugeklappt, das simulierte Prüfen und Senden darin; der Link zur Einrichtung steht darunter */
function OhneEric(props: ElsterSubmitProps) {
  const id = useId();
  const [eigen, setEigen] = useState(false);
  const { offen, onOffen } = props.aufgeklappt ?? { offen: eigen, onOffen: setEigen };
  return (
    <div className="stack elster-zu">
      <EinklappAbschnitt id={id} titel="Über ERiC senden" kurz="nicht eingerichtet" name={`Über ERiC senden: ${props.title}`} offen={offen} onOffen={onOffen}>
        <SendeFormular {...props} className="stack" eingeklappt nurPruefen={false} />
      </EinklappAbschnitt>
      {/* Die Meldung kann von einer anderen Aktion der Seite kommen (Storno der Ausschüttung) und darf zugeklappt nicht verschwinden */}
      {!offen && <NoticeBanner notice={props.notice ?? null} />}
      <p className="small elster-zu-satz">
        <Link {...EINSTELLUNGEN_ELSTER}>ERiC einrichten</Link>
      </p>
    </div>
  );
}

/**
 * Satz statt PIN, Test-Schalter und Knopf, wenn ERiC eingerichtet ist, aber die eigene Hersteller-ID fehlt: ERiC lehnt dann
 * schon das Prüfen und jeden Abruf ab (DESIGN.md, Gesperrte Knöpfe: geht grundsätzlich nicht, also fehlt der Knopf)
 */
export function HerstellerIdFehlt({ zum }: { zum: "Senden" | "Abrufen" }) {
  return (
    <p className="small elster-zu-satz">
      Zum {zum} fehlt die eigene Hersteller-ID (ELSTER_HERSTELLER_ID). <NewTabLink href={HERSTELLER_ID_DOCS}>Hersteller-ID beantragen</NewTabLink>
    </p>
  );
}

/** Sendekarte mit ERiC ohne eigene Hersteller-ID; die Meldung der Seite bleibt, sie kann von einer anderen Aktion kommen (Storno der Ausschüttung) */
function OhneHerstellerId({ title, notice }: { title: string; notice: Notice }) {
  return (
    <section className="stack elster-zu" aria-label={`Über ERiC senden: ${title}`}>
      <h3 className="elster-zu-titel">Über ERiC senden</h3>
      <HerstellerIdFehlt zum="Senden" />
      <NoticeBanner notice={notice} />
    </section>
  );
}

function SendeFormular({
  setup,
  title,
  className = "card",
  ready,
  busy,
  notice = null,
  lockedHint,
  confirmTitle,
  confirmText,
  confirmLabel = "Verbindlich senden",
  confirmDanger = false,
  confirmFacts,
  footer,
  pruefen,
  onSubmit,
  nurPruefen,
  eingeklappt = false,
}: ElsterSubmitProps & {
  /** Ohne Zertifikat: nur „Nur prüfen“, statt PIN, Test-Schalter und Sendeknopf ein Satz mit Link zum Hochladen */
  nurPruefen: boolean;
  /** Im zugeklappten Abschnitt ohne ERiC: Dessen Überschrift steht schon da, der Titel benennt nur das Formular */
  eingeklappt?: boolean;
}) {
  const headingId = useId();
  const [pin, setPin] = useState("");
  const [testOnly, setTestOnly] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const live = submitKind(testOnly, setup.herstellerIdConfigured && !lockedHint) === "send";
  // Zertifikat und ready sind Voraussetzungen außerhalb des Formulars und sperren den Knopf; die PIN gehört ins Formular
  const { form, error, check } = useSubmitCheck({ pin: pin.length === 0 ? "Trag die PIN des Zertifikats ein." : null });

  async function transmit() {
    await onSubmit(live ? "send" : "test", pin);
    setPin("");
  }

  function send(event: FormEvent) {
    event.preventDefault();
    if (pruefen?.() === false || !check()) return;
    if (live) setConfirming(true);
    else void transmit();
  }

  return (
    <form
      ref={form}
      className={className}
      onSubmit={send}
      aria-labelledby={eingeklappt ? undefined : headingId}
      aria-label={eingeklappt ? title : undefined}
      noValidate
    >
      {!eingeklappt && <h2 id={headingId}>{title}</h2>}
      {nurPruefen ? (
        <p className="small" style={{ margin: 0 }}>
          Zum Senden fehlt das Zertifikat. <Link {...EINSTELLUNGEN_ELSTER}>In den Einstellungen hochladen</Link>
        </p>
      ) : (
        <>
          <CertificateStatus certificate={setup.certificate} />
          <Field label="Zertifikats-PIN" error={error("pin")}>
            {(control) => <input {...control} type="password" value={pin} onChange={(e) => setPin(e.target.value)} autoComplete="off" required />}
          </Field>
          <TestOnlyToggle setup={setup} testOnly={testOnly} lockedHint={lockedHint} onChange={setTestOnly} />
          <ConfirmDialog
            open={confirming}
            title={confirmTitle}
            confirmLabel={confirmLabel}
            danger={confirmDanger}
            facts={confirmFacts}
            onConfirm={() => void transmit()}
            onClose={() => setConfirming(false)}
          >
            <p>{confirmText}</p>
          </ConfirmDialog>
        </>
      )}
      <NoticeBanner notice={notice} />
      <div className="actions">
        <button type="button" className="btn" disabled={busy || !ready} onClick={() => pruefen?.() !== false && void onSubmit("validate")}>
          Nur prüfen
        </button>
        {!nurPruefen && (
          <button type="submit" className="btn btn-primary" disabled={busy || !ready || !setup.certificate} style={{ flexGrow: 1 }}>
            {busy ? "Läuft …" : live ? "Prüfen und senden" : "Prüfen und testweise senden"}
          </button>
        )}
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        {footer}
      </p>
    </form>
  );
}
