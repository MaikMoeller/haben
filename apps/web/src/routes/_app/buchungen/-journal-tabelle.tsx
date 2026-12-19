import { formatEuro, type VatPeriod, kalenderjahr } from "@haben/core";
import { Link, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { ConfirmDialog } from "../../../components/ConfirmDialog.tsx";
import { istPauschale, JOURNAL_SOURCE, shortDate, VorgangLink, vorgangZurHerkunft } from "../../../components/Ledger.tsx";
import { formatDate } from "../../../lib/format.ts";
import type { useAction } from "../../../lib/use-action.ts";
import { useZielzeile, zielzeile } from "../../../lib/use-zielzeile.ts";
import { type getJournal, reverseManualEntryFn } from "../../../server/functions/journal.ts";

/** Tabelle des Journals (Seite Buchungen) mit aufklappbaren Buchungszeilen und dem Storno manueller Buchungen */

export type Entry = Awaited<ReturnType<typeof getJournal>>[number];

/** Herkunft als Link auf Rechnung, Beleg (auch Vorsteuerfreigabe), Anlage, Bankumsatz oder Archivbeleg; ein Verweis, kein Status (DESIGN.md › Status) */
function SourceLink({ entry, rolle }: { entry: Entry; rolle: string }) {
  const label = entry.reversal ? "Gegenbuchung" : JOURNAL_SOURCE[entry.sourceType];
  const vorgang = vorgangZurHerkunft(entry);
  if (vorgang)
    return (
      <VorgangLink vorgang={vorgang} rolle={rolle} className="journal-source">
        {label}
      </VorgangLink>
    );
  if (istPauschale(entry.sourceType))
    return (
      <Link to="/pauschalen" search={{ jahr: kalenderjahr(entry.date) }} className="journal-source">
        {label}
      </Link>
    );
  // Manuelle Buchungen und übernommene ohne Verweis auf einen Beleg haben keinen Vorgang außerhalb des Journals
  if (entry.sourceType === "manuell" || entry.sourceType === "eroeffnung" || entry.sourceType === "import")
    return <span className="journal-source">{label}</span>;
  if (entry.sourceType === "lohn")
    return (
      <Link to="/lohn" search={{ jahr: kalenderjahr(entry.date), monat: Number(entry.date.slice(5, 7)) }} className="journal-source">
        {label}
      </Link>
    );
  if (entry.sourceType === "kasse")
    return (
      <Link to="/kasse" search={{ jahr: kalenderjahr(entry.date) }} className="journal-source">
        {label}
      </Link>
    );
  return (
    <Link to="/bank" className="journal-source">
      {label}
    </Link>
  );
}

/** Konten einer Seite: das größte zuerst, weitere als „+n“ */
function Accounts({ lines, period }: { lines: Entry["lines"]; period: VatPeriod }) {
  if (lines.length === 0) return null;
  const [main, ...rest] = [...lines].sort((a, b) => b.debit + b.credit - (a.debit + a.credit));
  return (
    <>
      <Link
        to="/konten/$konto"
        params={{ konto: main!.account }}
        search={{ jahr: period.year, zeitraum: `m${period.month}` }}
        className="mono"
        title={main!.name}
      >
        {main!.account}
      </Link>
      {rest.length > 0 && <span className="more">+{rest.length}</span>}
      <div className="small muted">{main!.name}</div>
    </>
  );
}

/** Storno einer manuellen Buchung, mit Rückfrage im Dialog */
function ReverseButton({ entry, busy, onConfirm }: { entry: Entry; busy: boolean; onConfirm: () => void }) {
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setConfirming(true)} aria-label={`${entry.description} stornieren`}>
        Stornieren
      </button>
      <ConfirmDialog
        open={confirming}
        title={`Buchung „${entry.description}“ stornieren?`}
        facts={[
          { label: "Datum", value: formatDate(entry.date) },
          { label: "Betrag", value: formatEuro(entry.lines.reduce((summe, line) => summe + line.debit, 0)), strong: true },
        ]}
        confirmLabel="Stornieren"
        danger
        onConfirm={onConfirm}
        onClose={() => setConfirming(false)}
      >
        <p>Die Buchung bleibt stehen; Haben legt eine Gegenbuchung an.</p>
      </ConfirmDialog>
    </>
  );
}

export type Aktion = Omit<ReturnType<typeof useAction>, "notice">;

/** `zuruecksetzen` leert auch, was in den Feldern getippt und noch nicht in der Adresse ist */
export function JournalTabelle({
  entries,
  period,
  rolle,
  aktion,
  zuruecksetzen,
}: {
  entries: Entry[];
  period: VatPeriod;
  rolle: string;
  aktion: Aktion;
  zuruecksetzen: () => void;
}) {
  const { open, toggle } = useAufgeklappt();
  const ziel = useZielzeile();
  const total = entries.reduce((s, e) => s + amount(e), 0);
  return (
    <table className="report-table journal-table sticky-head stack-table">
      <thead>
        <tr>
          <th scope="col" style={{ width: 28 }}>
            <span className="visually-hidden">Details</span>
          </th>
          <th scope="col">Datum</th>
          <th scope="col">Herkunft</th>
          <th scope="col">Buchungstext</th>
          <th scope="col">Soll</th>
          <th scope="col">Haben</th>
          <th scope="col" className="num">
            Betrag
          </th>
          <th scope="col">Steuer</th>
        </tr>
      </thead>
      <tbody>
        {entries.map((e) => (
          <BuchungZeilen key={e.id} e={e} isOpen={open.has(e.id)} toggle={() => toggle(e.id)} ziel={ziel} period={period} rolle={rolle} aktion={aktion} />
        ))}
        {entries.length === 0 && (
          <tr>
            <td colSpan={8} className="muted">
              Keine Buchung passt zum Filter.{" "}
              <Link to="/buchungen" search={{ jahr: period.year, monat: period.month }} onClick={zuruecksetzen}>
                Filter zurücksetzen
              </Link>
            </td>
          </tr>
        )}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row" colSpan={6}>
            Summe
          </th>
          <td className="num">{formatEuro(total)}</td>
          <td />
        </tr>
      </tfoot>
    </table>
  );
}

const amount = (e: Entry) => e.lines.reduce((s, l) => s + l.debit, 0);

/** Eine Buchung: die Zeile, aufgeklappt ihre Buchungszeilen und für manuelle Buchungen das Storno */
function BuchungZeilen({
  e,
  isOpen,
  toggle,
  ziel,
  period,
  rolle,
  aktion,
}: {
  e: Entry;
  isOpen: boolean;
  toggle: () => void;
  ziel: string;
  period: VatPeriod;
  rolle: string;
  aktion: Aktion;
}) {
  const debit = e.lines.filter((l) => l.debit > 0);
  const credit = e.lines.filter((l) => l.credit > 0);
  const taxes = [...new Set(e.lines.map((l) => l.taxCode).filter(Boolean))];
  const stornierbar = rolle === "inhaber" && isOpen && (e.sourceType === "manuell" || e.sourceType === "eroeffnung") && !e.reversal && !e.reversed;
  return (
    <>
      <tr {...zielzeile(`buchung-${e.id}`, ziel)}>
        <td>
          <button
            type="button"
            className="expand-btn"
            aria-expanded={isOpen}
            aria-label={`Buchungszeilen ${isOpen ? "ausblenden" : "anzeigen"}`}
            onClick={toggle}
          >
            <span className={`chevron${isOpen ? " open" : ""}`} aria-hidden="true">
              ›
            </span>
          </button>
        </td>
        <td data-label="Datum">{shortDate(e.date)}</td>
        <td data-label="Herkunft">
          <SourceLink entry={e} rolle={rolle} />
        </td>
        <td data-label="Text">{e.description}</td>
        <td data-label="Soll">
          <Accounts lines={debit} period={period} />
        </td>
        <td data-label="Haben">
          <Accounts lines={credit} period={period} />
        </td>
        <td className="num" data-label="Betrag">
          {formatEuro(amount(e))}
        </td>
        <td className="small muted" data-label="Steuer">
          {taxes.join(", ")}
          {e.reversed && " storniert"}
        </td>
      </tr>
      {isOpen && e.lines.map((l) => <BuchungsZeile key={l.id} line={l} period={period} />)}
      {stornierbar && (
        <tr className="lines-row">
          <td colSpan={8} style={{ textAlign: "right" }}>
            <StornoKnopf entry={e} aktion={aktion} />
          </td>
        </tr>
      )}
    </>
  );
}

/** Aufgeklappte Zeile einer Buchung mit Konto, Soll, Haben und Steuerschlüssel */
function BuchungsZeile({ line: l, period }: { line: Entry["lines"][number]; period: VatPeriod }) {
  return (
    <tr className="lines-row">
      <td />
      <td />
      <td />
      <td data-label="Konto">
        <Link to="/konten/$konto" params={{ konto: l.account }} search={{ jahr: period.year, zeitraum: `m${period.month}` }} className="mono">
          {l.account}
        </Link>{" "}
        {l.name}
        {l.kost1 && <span className="small muted"> · KOST1 {l.kost1}</span>}
        {l.kost2 && <span className="small muted"> · KOST2 {l.kost2}</span>}
      </td>
      <td className="num" data-label="Soll">
        {l.debit ? formatEuro(l.debit) : ""}
      </td>
      <td className="num" data-label="Haben">
        {l.credit ? formatEuro(l.credit) : ""}
      </td>
      <td />
      <td className="small muted" data-label="Steuer">
        {l.taxCode ?? ""}
      </td>
    </tr>
  );
}

/** Storno einer manuellen Buchung; danach lädt die Seite das Journal neu */
function StornoKnopf({ entry, aktion: { busy, run } }: { entry: Entry; aktion: Aktion }) {
  const router = useRouter();
  const reverse = useServerFn(reverseManualEntryFn);
  return (
    <ReverseButton
      entry={entry}
      busy={busy}
      onConfirm={() =>
        void run(async () => {
          await reverse({ data: entry.id });
          await router.invalidate();
        }, `Storniert: ${entry.description}`)
      }
    />
  );
}

/** Buchungen, deren Zeilen aufgeklappt sind; ein Klick auf den Pfeil klappt sie auf oder zu */
function useAufgeklappt() {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (id: string) =>
    setOpen((prevOpen) => {
      const nextOpen = new Set(prevOpen);
      if (nextOpen.has(id)) nextOpen.delete(id);
      else nextOpen.add(id);
      return nextOpen;
    });
  return { open, toggle };
}
