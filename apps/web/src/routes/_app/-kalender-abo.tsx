import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog.tsx";
import { Field } from "../../components/Field.tsx";
import { FormDialog } from "../../components/FormDialog.tsx";
import { Icon } from "../../components/Icon.tsx";
import { NoticeBanner } from "../../components/NoticeBanner.tsx";
import { copyText } from "../../lib/zwischenablage.ts";
import { useAction } from "../../lib/use-action.ts";
import { createFristenAbo, type getFristen, reactivateFristenAbo, revokeFristenAbo } from "../../server/functions/fristen.ts";

type AboDaten = Pick<Awaited<ReturnType<typeof getFristen>>, "abo" | "aboStatus">;
type Rueckfrage = "neu" | "beenden" | "uebernehmen";
export type KalenderAbo = ReturnType<typeof useKalenderAbo>;

/** Zustand und Aktionen des Kalender-Abos; den Link gibt es nur direkt nach dem Erzeugen */
export function useKalenderAbo({ abo, aboStatus }: AboDaten) {
  const router = useRouter();
  const create = useServerFn(createFristenAbo);
  const revoke = useServerFn(revokeFristenAbo);
  const reactivate = useServerFn(reactivateFristenAbo);
  const { busy, notice, run } = useAction();
  const [url, setUrl] = useState<string | null>(null);
  const [dialogOffen, setDialogOffen] = useState(false);
  const [rueckfrage, setRueckfrage] = useState<Rueckfrage | null>(null);
  // Nach „Abo beenden“ schließen Rückfrage und Dialog; der Fokus geht an den Knopf im Seitenkopf statt an <body>
  const [fokusZumKnopf, setFokusZumKnopf] = useState(false);

  const erzeugen = () =>
    void run(async () => {
      const { token } = await create();
      setUrl(`${window.location.origin}/api/fristen/kalender?token=${token}`);
      await router.invalidate();
    });
  const beenden = () =>
    void run(async () => {
      await revoke();
      setUrl(null);
      setDialogOffen(false);
      await router.invalidate();
      setFokusZumKnopf(true);
    }, "Kalender-Abo beendet.");
  const uebernehmen = () =>
    void run(async () => {
      await reactivate();
      await router.invalidate();
    }, "Kalender-Abo übernommen und reaktiviert.");
  const oeffnen = () => {
    setDialogOffen(true);
    if (!abo && !url) erzeugen();
  };

  return {
    abo,
    aboStatus,
    /** Deaktiviert oder unbestätigt: Dann steht der Hinweis auf der Seite statt des Knopfs im Kopf */
    gestoert: aboStatus.exists && Boolean(aboStatus.disabledAt || !aboStatus.ownerConfirmed),
    verantwortlich: aboStatus.responsibleName ?? aboStatus.responsibleId ?? "Noch nicht zugeordnet",
    busy,
    notice,
    url,
    dialogOffen,
    oeffnen,
    schliessen: () => setDialogOffen(false),
    fokusZumKnopf,
    setFokusZumKnopf,
    rueckfrage,
    setRueckfrage,
    erzeugen,
    beenden,
    uebernehmen,
  };
}

/** Knopf im Seitenkopf */
export function KalenderAboKnopf({ kalender: { abo, busy, gestoert, oeffnen, fokusZumKnopf, setFokusZumKnopf } }: { kalender: KalenderAbo }) {
  const knopf = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!fokusZumKnopf || busy || !knopf.current) return;
    knopf.current.focus();
    setFokusZumKnopf(false);
  }, [fokusZumKnopf, busy, setFokusZumKnopf]);
  if (gestoert) return null;
  return (
    <div className="actions">
      <button ref={knopf} type="button" className="btn" disabled={busy} onClick={oeffnen}>
        <Icon name="calendar" size={16} />
        {abo ? "Kalender-Abo" : "Kalender-Abo einrichten"}
      </button>
    </div>
  );
}

/** Meldungen auf der Seite: Ergebnis einer Aktion und der Hinweis auf ein Abo, das gerade nicht gilt */
export function KalenderAboHinweis({ kalender }: { kalender: KalenderAbo }) {
  const { aboStatus, busy, dialogOffen, gestoert, notice, setRueckfrage, verantwortlich } = kalender;
  return (
    <>
      {!dialogOffen && <NoticeBanner notice={notice} />}
      {gestoert && (
        <section className="card" aria-labelledby="kalender-abo-titel">
          <h2 id="kalender-abo-titel" style={{ margin: 0, fontSize: 16 }}>
            Erinnerungen im Kalender
          </h2>
          <p role="status" style={{ margin: 0 }}>
            {aboStatus.disabledAt
              ? `Kalender-Abo deaktiviert: ${aboStatus.disabledReason === "inhaberrolle-entzogen" ? "Inhaberrolle entzogen oder Zugang gesperrt" : "Verantwortung noch nicht zugeordnet"}.`
              : "Kalender-Abo unbestätigt: Der Verantwortliche hat seine Inhaberrolle seit über 30 Tagen nicht bestätigt."}
          </p>
          <p className="small muted" style={{ margin: 0 }}>
            Verantwortlich: {verantwortlich}
          </p>
          <div className="actions" style={{ flexWrap: "wrap" }}>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={() => setRueckfrage("beenden")}>
              Abo beenden
            </button>
            {aboStatus.canTakeOver && (
              <button type="button" className="btn" disabled={busy} onClick={() => setRueckfrage("uebernehmen")}>
                Übernehmen und reaktivieren
              </button>
            )}
          </div>
        </section>
      )}
    </>
  );
}

/** Dialog zum Einrichten und Verwalten; ein neuer Link baut den Inhalt neu auf, damit „Kopiert“ nicht stehen bleibt */
export function KalenderAboDialog({ kalender }: { kalender: KalenderAbo }) {
  const { dialogOffen, schliessen, url } = kalender;
  return (
    <>
      <FormDialog open={dialogOffen} title="Erinnerungen im Kalender" onClose={schliessen}>
        <form method="dialog" noValidate className="kalender-abo">
          {url ? <NeuerLink key={url} url={url} kalender={kalender} /> : <Verwalten kalender={kalender} />}
        </form>
      </FormDialog>
      <Rueckfragen kalender={kalender} />
    </>
  );
}

function NeuerLink({ url, kalender: { notice } }: { url: string; kalender: KalenderAbo }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const feld = useRef<HTMLInputElement>(null);
  // Der Link ersetzt den Inhalt des offenen Dialogs samt dem Knopf, der den Fokus hatte
  useEffect(() => feld.current?.focus(), []);
  return (
    <>
      <ul className="kalender-abo-liste small">
        <li>Erinnerung 3 Tage vorher und am Morgen der Frist. Erledigtes verschwindet beim nächsten Abgleich.</li>
        <li>Geht mit iPhone, Android, Outlook und Thunderbird.</li>
        <li>Manche Kalender, etwa Google, übernehmen die Erinnerungen nicht; stell sie dort selbst ein.</li>
      </ul>
      <Field
        label="Abo-Link"
        hint={copied === false ? "Kopieren ging nicht. Der Link ist markiert, kopiere ihn von Hand." : copied ? "Kopiert." : undefined}
        announceHint
      >
        {(control) => <input {...control} ref={feld} className="mono" spellCheck={false} readOnly value={url} onFocus={(e) => e.currentTarget.select()} />}
      </Field>
      <div className="banner">
        <Icon name="alert" />
        <span>Nur jetzt sichtbar. Wer den Link hat, sieht deine Fristen.</span>
      </div>
      <NoticeBanner notice={notice} />
      <div className="actions">
        <button type="submit" className="btn">
          Schließen
        </button>
        <a className="btn" href={url.replace(/^https?:/, "webcal:")}>
          Im Kalender öffnen
        </a>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() =>
            void copyText(url).then((ok) => {
              setCopied(ok);
              if (!ok) feld.current?.focus();
            })
          }
        >
          {copied ? "Kopiert" : "Link kopieren"}
        </button>
      </div>
    </>
  );
}

function Verwalten({ kalender: { abo, busy, notice, setRueckfrage, verantwortlich } }: { kalender: KalenderAbo }) {
  return (
    <>
      {abo ? (
        <>
          <p>Dein Abo ist aktiv. Link verloren? Ein neuer ersetzt den alten.</p>
          <p className="small muted">Verantwortlich: {verantwortlich}</p>
        </>
      ) : (
        <p className="muted" role="status">
          {busy ? "Abo-Link wird erzeugt …" : "Kein Kalender-Abo eingerichtet."}
        </p>
      )}
      <NoticeBanner notice={notice} />
      <div className="actions">
        {abo && (
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => setRueckfrage("beenden")}>
            Abo beenden
          </button>
        )}
        <button type="submit" className="btn">
          Schließen
        </button>
        {abo && (
          <button type="button" className="btn" disabled={busy} onClick={() => setRueckfrage("neu")}>
            Neuen Link erzeugen
          </button>
        )}
      </div>
    </>
  );
}

function Rueckfragen({ kalender: { beenden, erzeugen, rueckfrage, setRueckfrage, uebernehmen } }: { kalender: KalenderAbo }) {
  const schliessen = () => setRueckfrage(null);
  return (
    <>
      <ConfirmDialog
        open={rueckfrage === "uebernehmen"}
        title="Kalender-Abo übernehmen und reaktivieren?"
        confirmLabel="Übernehmen und reaktivieren"
        onConfirm={uebernehmen}
        onClose={schliessen}
      >
        <p>Du übernimmst die Verantwortung. Der bisherige Kalender-Link bleibt erhalten.</p>
      </ConfirmDialog>
      <ConfirmDialog open={rueckfrage === "beenden"} title="Kalender-Abo beenden?" confirmLabel="Abo beenden" danger onConfirm={beenden} onClose={schliessen}>
        <p>Der Link wird sofort ungültig, abonnierte Kalender bekommen die Fristen nicht mehr. Ein neues Abo muss jeder Kalender wieder einrichten.</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={rueckfrage === "neu"}
        title="Neuen Abo-Link erzeugen?"
        confirmLabel="Neuen Link erzeugen"
        danger
        onConfirm={erzeugen}
        onClose={schliessen}
      >
        <p>Der bisherige Link wird sofort ungültig. Jeder Kalender muss danach den neuen Link abonnieren.</p>
      </ConfirmDialog>
    </>
  );
}
