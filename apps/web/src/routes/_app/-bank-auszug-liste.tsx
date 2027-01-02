import { auszugSaldenPruefung, formatEuro } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { ConfirmDialog, type ConfirmFact } from "../../components/ConfirmDialog.tsx";
import { Icon } from "../../components/Icon.tsx";
import { type ActionMenuItem, MoreActionsMenu } from "../../components/MoreActionsMenu.tsx";
import { NewTabLink } from "../../components/NewTabLink.tsx";
import { NoticeBanner } from "../../components/NoticeBanner.tsx";
import { Status } from "../../components/Status.tsx";
import { formatDate } from "../../lib/format.ts";
import { auszugName, saldenHinweise, vorgaengerEnde } from "../../lib/kontoauszug.ts";
import { useAction } from "../../lib/use-action.ts";
import { auszugFestschreibenFn, auszugLoeschenFn, auszugStornierenFn, type getKontoauszuege } from "../../server/functions/bank-auszuege.ts";

export type AuszugZeile = Awaited<ReturnType<typeof getKontoauszuege>>["auszuege"][number];

type Aktion = "festschreiben" | "loeschen" | "stornieren";

const ERFOLG: Record<Aktion, string> = { festschreiben: "Auszug festgeschrieben.", loeschen: "Auszug gelöscht.", stornieren: "Auszug storniert." };

const betrag = (cent: number | null) => (cent === null ? "–" : formatEuro(cent));

/** Was die Rückfrage nennt: worüber entschieden wird, bevor sich nichts mehr ändern lässt */
const fakten = (a: AuszugZeile, konto: string): ConfirmFact[] => [
  { label: "Konto", value: konto },
  { label: "Umsätze", value: String(a.transactionIds.length) },
  { label: "Anfangssaldo", value: betrag(a.openingBalance) },
  { label: "Endsaldo", value: betrag(a.closingBalance) },
];

const hinweiseZu = (a: AuszugZeile, auszuege: AuszugZeile[]) =>
  a.cancelledAt
    ? []
    : saldenHinweise(
        auszugSaldenPruefung({ anfang: a.openingBalance, ende: a.closingBalance, betraege: [a.sum], vorgaengerEnde: vorgaengerEnde(auszuege, a) }),
      );

const RUECKFRAGEN: Record<Aktion, { titel: string; knopf: string; danger: boolean; text: string }> = {
  festschreiben: {
    titel: "festschreiben?",
    knopf: "Festschreiben",
    danger: false,
    text: "Datei, Angaben und Umsätze lassen sich danach nicht mehr ändern. Einen Fehler hebst du nur mit einem Storno auf.",
  },
  loeschen: { titel: "löschen?", knopf: "Löschen", danger: true, text: "Haben löscht den Entwurf und seine Datei. Die Umsätze bleiben." },
  stornieren: {
    titel: "stornieren?",
    knopf: "Stornieren",
    danger: true,
    text: "Der Auszug bleibt samt Datei stehen und ist als storniert gekennzeichnet. Seine Umsätze lassen sich danach einem neuen Auszug zuordnen.",
  },
};

export function AuszugListe({
  konto,
  auszuege,
  onNeu,
  onBearbeiten,
}: {
  konto: string;
  auszuege: AuszugZeile[];
  onNeu: () => void;
  onBearbeiten: (auszug: AuszugZeile) => void;
}) {
  const router = useRouter();
  const funktionen = {
    festschreiben: useServerFn(auszugFestschreibenFn),
    loeschen: useServerFn(auszugLoeschenFn),
    stornieren: useServerFn(auszugStornierenFn),
  };
  const [rueckfrage, setRueckfrage] = useState<{ aktion: Aktion; auszug: AuszugZeile } | null>(null);
  const { busy, notice, run } = useAction();
  const text = rueckfrage && RUECKFRAGEN[rueckfrage.aktion];
  const warnungen = rueckfrage ? hinweiseZu(rueckfrage.auszug, auszuege) : [];

  function ausfuehren({ aktion, auszug }: { aktion: Aktion; auszug: AuszugZeile }) {
    void run(async () => {
      await funktionen[aktion]({ data: { id: auszug.id } });
      await router.invalidate();
    }, ERFOLG[aktion]);
  }

  return (
    <section className="card" aria-label="Hochgeladene Kontoauszüge">
      <NoticeBanner notice={notice} />
      <ConfirmDialog
        open={rueckfrage !== null}
        title={rueckfrage && text ? `${auszugName(rueckfrage.auszug)} ${text.titel}` : ""}
        confirmLabel={text?.knopf ?? ""}
        danger={text?.danger ?? false}
        onConfirm={() => rueckfrage && ausfuehren(rueckfrage)}
        onClose={() => setRueckfrage(null)}
        {...(rueckfrage && { facts: fakten(rueckfrage.auszug, konto) })}
      >
        {warnungen.length > 0 && <div className="banner banner-warn">{warnungen.join(" ")}</div>}
        <p>{text?.text}</p>
      </ConfirmDialog>
      {auszuege.length === 0 ? (
        <>
          <p className="muted">Noch kein Kontoauszug. Lade einen Auszug hoch und wähle seine Umsätze.</p>
          <div>
            <button type="button" className="btn btn-primary" onClick={onNeu}>
              <Icon name="upload" size={16} />
              Auszug hochladen
            </button>
          </div>
        </>
      ) : (
        <table className="report-table stack-table">
          <thead>
            <tr>
              <th scope="col">Auszug</th>
              <th scope="col" className="num">
                Umsätze
              </th>
              <th scope="col" className="num">
                Anfang
              </th>
              <th scope="col" className="num">
                Ende
              </th>
              <th scope="col">Status</th>
              <th scope="col">
                <span className="visually-hidden">Aktion</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {auszuege.map((a) => (
              <Zeile
                key={a.id}
                auszug={a}
                auszuege={auszuege}
                busy={busy}
                onBearbeiten={() => onBearbeiten(a)}
                onAktion={(aktion) => setRueckfrage({ aktion, auszug: a })}
              />
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function Zeile({
  auszug: a,
  auszuege,
  busy,
  onBearbeiten,
  onAktion,
}: {
  auszug: AuszugZeile;
  auszuege: AuszugZeile[];
  busy: boolean;
  onBearbeiten: () => void;
  onAktion: (aktion: Aktion) => void;
}) {
  const hinweise = hinweiseZu(a, auszuege);
  const punkte: ActionMenuItem[] = a.cancelledAt
    ? []
    : a.lockedAt
      ? [{ key: "stornieren", label: "Stornieren …", danger: true, disabled: busy, onSelect: () => onAktion("stornieren") }]
      : [
          { key: "bearbeiten", label: "Bearbeiten …", onSelect: onBearbeiten },
          { key: "festschreiben", label: "Festschreiben …", disabled: busy, onSelect: () => onAktion("festschreiben") },
          { key: "loeschen", label: "Löschen …", danger: true, disabled: busy, onSelect: () => onAktion("loeschen") },
        ];
  return (
    <tr style={a.cancelledAt ? { color: "var(--text-subtle)" } : undefined}>
      <td data-label="Auszug" style={{ overflowWrap: "anywhere" }}>
        <NewTabLink href={`/api/bankauszug/${a.id}`}>{auszugName(a)}</NewTabLink>
        <div className="small muted">{a.filename}</div>
        {hinweise.map((h) => (
          <div key={h} className="small" style={{ color: "var(--warning-text)" }}>
            {h}
          </div>
        ))}
      </td>
      <td data-label="Umsätze" className="num">
        {a.transactionIds.length}
      </td>
      <td data-label="Anfang" className="num">
        {betrag(a.openingBalance)}
      </td>
      <td data-label="Ende" className="num">
        {betrag(a.closingBalance)}
      </td>
      <td data-label="Status">
        {a.cancelledAt ? (
          <Status tone="danger" detail={`am ${formatDate(a.cancelledAt)}`}>
            Storniert
          </Status>
        ) : a.lockedAt ? (
          <Status tone="ok">Festgeschrieben</Status>
        ) : (
          <Status draft>Entwurf</Status>
        )}
      </td>
      <td>{punkte.length > 0 && <MoreActionsMenu label={`Aktionen für ${auszugName(a)}`} items={punkte} schwebend />}</td>
    </tr>
  );
}
