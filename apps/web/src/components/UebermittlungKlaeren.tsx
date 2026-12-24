import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useId, useState, type FormEvent } from "react";
import { NACHWEIS_MAX, NACHWEIS_MIN } from "../lib/elster.ts";
import { formatDateTime } from "../lib/format.ts";
import { useAction, type Notice } from "../lib/use-action.ts";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import { klaereElsterUebermittlung } from "../server/functions/elster-klaerung.ts";
import type { UnklareUebermittlung } from "../server/modules/elster/index.ts";
import { Field } from "./Field.tsx";
import { FormDialog } from "./FormDialog.tsx";
import { Icon } from "./Icon.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";

/** Warum die Sendekarte nur testweise sendet, solange eine Übermittlung unklar ist (`lockedHint`) */
export const ERST_KLAEREN = "Echt senden geht erst, wenn die unklare Übermittlung geklärt ist.";

type Ergebnis = "angekommen" | "nicht-angekommen";

/** Warum geklärt werden muss, derselbe Satz im Hinweis und im Dialog */
const GRUND: Record<UnklareUebermittlung["grund"], string> = {
  neustart: "Der Server startete neu, bevor ELSTER antwortete.",
  "ohne-bestaetigung": "ERiC endete, ohne dass ELSTER den Eingang bestätigte.",
  "nicht-gespeichert": "ELSTER hat sie angenommen, Haben konnte das aber nicht speichern.",
};

interface UebermittlungKlaerenProps {
  unklar: UnklareUebermittlung | null | undefined;
  /** Wer die Abgabe bekommt, im Dativ mit Artikel: Die Zusammenfassende Meldung geht nicht an das Finanzamt */
  beim?: string;
  /** Zeigt das Ergebnis, wenn die Seite sich danach neu aufbaut und eine eigene Meldung hier verlöre (Voranmeldung) */
  melden?: (notice: Notice) => void;
}

/**
 * Hinweis an einer Abgabe, deren letzte Übermittlung unklar oder nicht gespeichert ist, mit dem Dialog zum Klären (#2941,
 * #3825). Er steht außerhalb der Sendekarte, weil sie ohne ERiC zugeklappt ist und bei manchen Abgaben ganz fehlt. Ohne
 * unklare Übermittlung zeigt er nur noch das Ergebnis der Klärung; die Seite rendert ihn deshalb immer.
 */
export function UebermittlungKlaeren({ unklar, beim = "beim Finanzamt", melden }: UebermittlungKlaerenProps) {
  const [offen, setOffen] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  if (!unklar) return <NoticeBanner notice={notice} />;
  const angenommen = unklar.grund === "nicht-gespeichert";
  return (
    <div className="banner banner-warn banner-aktion" role="alert">
      <Icon name="alert" />
      <span>
        <strong>
          Übermittlung vom {formatDateTime(unklar.am)} Uhr {angenommen ? "nicht gespeichert" : "unklar"}.
        </strong>{" "}
        {GRUND[unklar.grund]} {angenommen ? "Trag sie nach" : `Kläre, ob sie ${beim} angekommen ist`}; bis dahin sendet Haben nicht erneut.
      </span>
      <button type="button" className="btn btn-sm" onClick={() => setOffen(true)}>
        Klären
      </button>
      <FormDialog open={offen} title={unklar.nurNachtragen ? "Übermittlung nachtragen" : "Unklare Übermittlung klären"} onClose={() => setOffen(false)}>
        <KlaerungForm key={unklar.id} unklar={unklar} beim={beim} melden={melden ?? setNotice} onClose={() => setOffen(false)} />
      </FormDialog>
    </div>
  );
}

const FOLGE_ANGEKOMMEN = "Haben vermerkt die Abgabe mit den Werten, die damals gesendet wurden, und schreibt sie fest. Gesendet wird nichts.";

const KNOPF = { angekommen: "Als übermittelt vermerken", "nicht-angekommen": "Senden wieder freigeben" } as const;

function KlaerungForm({
  unklar,
  beim,
  melden,
  onClose,
}: {
  unklar: UnklareUebermittlung;
  beim: string;
  melden: (notice: Notice) => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const klaeren = useServerFn(klaereElsterUebermittlung);
  const { busy, notice, run } = useAction();
  // Nur wenn ELSTER sie angenommen hat, kennt Haben die Antwort und hat mit dem Transferticket den Nachweis
  const angenommen = unklar.grund === "nicht-gespeichert";
  const [ergebnis, setErgebnis] = useState<Ergebnis | null>(unklar.nurNachtragen ? "angekommen" : null);
  const [nachweis, setNachweis] = useState(angenommen && unklar.transferTicket ? `Transferticket ${unklar.transferTicket}` : "");
  const { form, error, check } = useSubmitCheck({
    ergebnis: ergebnis ? null : "Wähle, ob die Abgabe angekommen ist.",
    nachweis: nachweis.trim().length >= NACHWEIS_MIN ? null : `Trag einen Nachweis mit mindestens ${NACHWEIS_MIN} Zeichen ein.`,
  });

  async function absenden(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!check() || !ergebnis) return;
    await run(async () => {
      const { hinweis } = await klaeren({ data: { id: unklar.id, ergebnis, nachweis } });
      const text = ergebnis === "angekommen" ? `${unklar.titel} als übermittelt vermerkt.` : `${unklar.titel} kannst du jetzt erneut senden.`;
      await router.invalidate({ sync: true });
      onClose();
      // Erst nach dem Schließen: Der Knopf „Klären“ ist dann weg, und unter dem offenen Dialog nähme die Meldung keinen Fokus an
      melden({ tone: hinweis ? "info" : "ok", text: hinweis ? `${text}\n${hinweis}` : text, fokus: true });
    });
  }

  return (
    <form ref={form} onSubmit={absenden} noValidate>
      <p style={{ marginBottom: 0 }}>
        {unklar.titel}, gesendet am {formatDateTime(unklar.am)} Uhr. {GRUND[unklar.grund]}{" "}
        {angenommen ? "Erneut gesendet wäre sie doppelt." : `Abfragen lässt sich das bei ELSTER nicht, frag ${beim} nach.`}
        {unklar.nurNachtragen && ` ${FOLGE_ANGEKOMMEN}`}
      </p>
      {unklar.transferTicket && !angenommen && (
        <p style={{ marginBottom: 0 }}>
          Transferticket: <span className="mono">{unklar.transferTicket}</span>
        </p>
      )}
      {!unklar.nurNachtragen && <ErgebnisWahl wahl={ergebnis} setWahl={setErgebnis} beim={beim} fehler={error("ergebnis")} />}
      <Field
        label="Nachweis"
        hint={`Wer hat es wann bestätigt? Mindestens ${NACHWEIS_MIN} Zeichen; steht mit deinem Namen und der Zeit im Änderungsprotokoll.`}
        error={error("nachweis")}
      >
        {(control) => (
          <textarea {...control} value={nachweis} onChange={(event) => setNachweis(event.target.value)} rows={3} maxLength={NACHWEIS_MAX} required />
        )}
      </Field>
      <NoticeBanner notice={notice} />
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Abbrechen
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "Läuft …" : ergebnis ? KNOPF[ergebnis] : "Klärung speichern"}
        </button>
      </div>
    </form>
  );
}

/** Beide Antworten mit ihrer Folge */
function ErgebnisWahl({ wahl, setWahl, beim, fehler }: { wahl: Ergebnis | null; setWahl: (wahl: Ergebnis) => void; beim: string; fehler: string | undefined }) {
  const id = useId();
  const optionen = [
    {
      value: "angekommen",
      label: `${beim.charAt(0).toUpperCase()}${beim.slice(1)} angekommen`,
      folge: FOLGE_ANGEKOMMEN,
    },
    {
      value: "nicht-angekommen",
      label: "Nicht angekommen",
      folge: "Danach kannst du erneut senden. Lag die Abgabe doch schon vor, ist sie dann doppelt.",
    },
  ] as const;
  return (
    <fieldset className="choice-group">
      <legend>Ergebnis</legend>
      {optionen.map((option) => (
        <div key={option.value} className="checkbox-hinted">
          <label className="checkbox">
            <input
              type="radio"
              name={id}
              value={option.value}
              checked={wahl === option.value}
              onChange={() => setWahl(option.value)}
              aria-invalid={fehler ? true : undefined}
              aria-describedby={`${fehler ? `${id}-fehler ` : ""}${id}-${option.value}`}
            />
            {option.label}
          </label>
          <span id={`${id}-${option.value}`} className="field-hint">
            {option.folge}
          </span>
        </div>
      ))}
      {fehler && (
        <span id={`${id}-fehler`} className="field-error">
          {fehler}
        </span>
      )}
    </fieldset>
  );
}
