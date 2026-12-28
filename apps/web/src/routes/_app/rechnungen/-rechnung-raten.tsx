import { belegartWorte, formatEuro, naechsteRate, type OffeneRate, summeOffen } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { ConfirmDialog } from "../../../components/ConfirmDialog.tsx";
import { NewTabLink } from "../../../components/NewTabLink.tsx";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { SendMailForm } from "../../../components/SendMail.tsx";
import { Status } from "../../../components/Status.tsx";
import { TrimmedList } from "../../../components/TrimmedList.tsx";
import { formatDate } from "../../../lib/format.ts";
import { useHeute } from "../../../lib/heute.ts";
import { useAction } from "../../../lib/use-action.ts";
import { ratenzahlungAufhebenFn, restFaelligStellenFn } from "../../../server/functions/ratenzahlung.ts";
import type { Detail } from "./-rechnung-daten.ts";

type Rueckfrage = "rest" | "aufheben" | null;

/** Ratenzahlung zur Rechnung (#4065): Stand jeder Rate, das Schreiben, „Rest fällig stellen“ und „Aufheben“ */
export function Ratenzahlung({
  data,
  inhaber,
  mailingId,
  onMail,
  onMailDone,
}: {
  data: Detail;
  inhaber: boolean;
  mailingId: string | undefined;
  onMail: (id: string) => void;
  onMailDone: (message: string) => void;
}) {
  const today = useHeute();
  const { busy, notice, setNotice, run } = useAction();
  if (data.ratenzahlungen.length === 0) return null;
  const stand = data.statusFacts?.raten?.stand ?? [];
  // Zahlungen füllen die Raten der Reihe nach: Erledigt sind immer die ersten
  const erledigt = stand.filter((r) => r.open === 0);
  const offen = stand.filter((r) => r.open > 0);
  const aenderbar = inhaber && naechsteRate(stand) !== null;

  return (
    <section className="card" aria-labelledby="raten-heading">
      <h2 id="raten-heading">Ratenzahlung</h2>
      {erledigt.length > 0 && <ErledigteRaten raten={erledigt} von={stand.length} />}
      <TrimmedList
        items={offen}
        noun="offenen Raten"
        title="Offene Raten"
        renderItem={(rate) => <RateZeile key={rate.nr} rate={rate} von={stand.length} today={today} />}
      />
      {offen.length > 0 && (
        <div className="history-row">
          <strong>Noch offen</strong>
          <strong className="amount">{formatEuro(summeOffen(offen))}</strong>
        </div>
      )}
      {data.ratenzahlungen.map(({ id, agreedOn, liftedOn }) => (
        <div key={id} className="history-row">
          <NewTabLink href={`/api/ratenzahlung/${id}`}>Vereinbarung vom {formatDate(agreedOn)}</NewTabLink>
          <span className="small muted">
            {liftedOn ? (
              `aufgehoben am ${formatDate(liftedOn)}`
            ) : aenderbar ? (
              <button type="button" className="link-button" onClick={() => onMail(id)}>
                per E-Mail
              </button>
            ) : null}
          </span>
        </div>
      ))}
      {mailingId && <SendMailForm key={mailingId} kind="ratenzahlung" id={mailingId} onDone={onMailDone} />}
      <NoticeBanner notice={notice} />
      {aenderbar && <RatenAktionen data={data} offen={offen} today={today} aktion={{ busy, setNotice, run }} />}
    </section>
  );
}

/** „Aufheben“ und „Rest fällig stellen“ mit ihren Rückfragen; die Meldung danach steht in der Karte, denn die Knöpfe verschwinden */
function RatenAktionen({
  data: { invoice, statusFacts },
  offen,
  today,
  aktion: { busy, setNotice, run },
}: {
  data: Detail;
  offen: readonly OffeneRate[];
  today: string;
  aktion: Pick<ReturnType<typeof useAction>, "busy" | "setNotice" | "run">;
}) {
  const router = useRouter();
  const rest = useServerFn(restFaelligStellenFn);
  const lift = useServerFn(ratenzahlungAufhebenFn);
  const [frage, setFrage] = useState<Rueckfrage>(null);
  const spaeter = summeOffen(offen.filter((r) => r.dueDate > today));
  const { wort } = belegartWorte(invoice.documentType);
  const fakten = [
    { label: wort, value: invoice.number ?? "" },
    { label: "Kunde", value: invoice.buyer?.name ?? "" },
  ];

  async function ausfuehren(aktion: typeof rest, meldung: string) {
    const ok = await run(async () => {
      await aktion({ data: invoice.id });
      await router.invalidate();
    });
    if (ok) setNotice({ tone: "ok", text: meldung, fokus: true });
  }

  return (
    <>
      <div className="actions">
        <div className="korrektur-aktion">
          <button type="button" className="btn" disabled={busy} aria-describedby="raten-aufheben-hinweis" onClick={() => setFrage("aufheben")}>
            Aufheben
          </button>
          <p id="raten-aufheben-hinweis" className="field-hint">
            Es gilt wieder die Fälligkeit der {wort}, danach kannst du neu vereinbaren.
          </p>
        </div>
        {spaeter > 0 && (
          <div className="korrektur-aktion">
            <button type="button" className="btn" disabled={busy} aria-describedby="raten-rest-hinweis" onClick={() => setFrage("rest")}>
              Rest fällig stellen
            </button>
            <p id="raten-rest-hinweis" className="field-hint">
              Die Vereinbarung bleibt, alle späteren Raten werden heute fällig.
            </p>
          </div>
        )}
      </div>
      <ConfirmDialog
        open={frage === "rest"}
        title="Rest fällig stellen?"
        confirmLabel="Rest fällig stellen"
        facts={[...fakten, { label: "Heute fällig werden", value: formatEuro(spaeter), strong: true }]}
        onConfirm={() => void ausfuehren(rest, "Der Rest ist heute fällig, ab morgen lässt er sich mahnen.")}
        onClose={() => setFrage(null)}
      >
        <p>
          Alle späteren Raten werden heute fällig. Ob du das verlangen darfst, hängt davon ab, was ihr vereinbart habt; das Schreiben von Haben regelt es nicht.
        </p>
        <p>Der Kunde bekommt davon keine Nachricht.</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={frage === "aufheben"}
        title="Ratenzahlung aufheben?"
        confirmLabel="Ratenzahlung aufheben"
        danger
        facts={
          statusFacts?.raten
            ? [
                ...fakten,
                { label: "Dann wieder fällig am", value: formatDate(statusFacts.raten.faelligLautRechnung) },
                { label: "Offener Betrag", value: formatEuro(summeOffen(offen)), strong: true },
              ]
            : []
        }
        onConfirm={() => void ausfuehren(lift, "Die Ratenzahlung ist aufgehoben.")}
        onClose={() => setFrage(null)}
      >
        <p>
          Danach gilt wieder die Fälligkeit der Rechnung für den ganzen offenen Betrag. Das Schreiben bleibt gespeichert, der Kunde bekommt keine Nachricht.
        </p>
      </ConfirmDialog>
    </>
  );
}

/** Alle erledigten Raten in einer Zeile, damit bei einem langen Plan die nächste offene vorn steht */
function ErledigteRaten({ raten, von }: { raten: readonly OffeneRate[]; von: number }) {
  return (
    <div className="history-row">
      <div>
        {raten.length === 1 ? "Rate 1" : `Raten 1 bis ${raten.length}`} von {von}
        {/* Auch ausgebucht oder verrechnet füllt eine Rate, darum nicht „bezahlt“ */}
        <span className="small muted" style={{ display: "block" }}>
          erledigt
        </span>
      </div>
      <span className="amount">{formatEuro(raten.reduce((s, r) => s + r.amount, 0))}</span>
    </div>
  );
}

function RateZeile({ rate: { nr, dueDate, amount, open }, von, today }: { rate: OffeneRate; von: number; today: string }) {
  const rest = open === amount ? "" : `, noch ${formatEuro(open)}`;
  return (
    <div className="history-row">
      <div>
        Rate {nr} von {von}
        <span className="small muted" style={{ display: "block" }}>
          {dueDate < today ? (
            <Status inline tone="warn" emphasis="urgent" detail={`Termin ${formatDate(dueDate)}${rest}`}>
              Überfällig
            </Status>
          ) : (
            `fällig ${formatDate(dueDate)}${rest}`
          )}
        </span>
      </div>
      <span className="amount">{formatEuro(amount)}</span>
    </div>
  );
}
