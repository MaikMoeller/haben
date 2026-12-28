import { formatEuro, parseEuro, formatDecimal, WRITE_OFF_KINDS } from "@haben/core";
import { getRouteApi, Link, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import { reverseWriteOffFn, writeOffRest } from "../../../server/functions/bank.ts";
import { formatDate } from "../../../lib/format.ts";
import { useHeute } from "../../../lib/heute.ts";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { useAction } from "../../../lib/use-action.ts";
import { useSubmitCheck } from "../../../lib/use-submit-check.ts";
import { ausbuchenFehler } from "./-ausbuchen-pruefung.ts";
import type { getInvoiceDetail } from "../../../server/functions/invoices.ts";
import { ConfirmDialog } from "../../../components/ConfirmDialog.tsx";
import { EinklappAbschnitt } from "../../../components/firma/EinklappAbschnitt.tsx";
import { Field } from "../../../components/Field.tsx";
import { KeineZahlung, ZahlungZeilen } from "../../../components/Zahlungen.tsx";
import { DatumFeld } from "../../../components/DatumFeld.tsx";

const appRoute = getRouteApi("/_app");

export type PaymentRow = Awaited<ReturnType<typeof getInvoiceDetail>>["payments"][number];

/**
 * Zahlungen auf die Rechnung: über die Bank zugeordnet oder bar im Kassenbuch, dazu der Weg zur Bareinnahme und, mit einem
 * Konto für Umsätze von Hand, zur Zahlung von Hand (#1867), und zur Ratenzahlung (#4065)
 */
export function Payments({
  invoiceId,
  payments,
  open,
  cashable,
  zahlungVonHand,
  ratenMoeglich,
}: {
  invoiceId: string;
  payments: PaymentRow[];
  open: number;
  cashable: boolean;
  zahlungVonHand: boolean;
  ratenMoeglich: boolean;
}) {
  // Die Steuerberatung sieht die Rechnung, aber nicht die Bank
  const rolle = appRoute.useRouteContext().user.role;
  return (
    <section className="card" aria-labelledby="payments-heading">
      <h2 id="payments-heading">Zahlungen</h2>
      {payments.length === 0 && <KeineZahlung rolle={rolle} />}
      <ZahlungZeilen zahlungen={payments} rolle={rolle} />
      {open > 0 && (cashable || zahlungVonHand || ratenMoeglich) && (
        <div className="actions">
          {cashable && (
            <Link className="btn" to="/kasse" search={{ rechnung: invoiceId }}>
              Barzahlung in der Kasse erfassen
            </Link>
          )}
          {zahlungVonHand && (
            <Link className="btn" to="/bank" search={{ rechnung: invoiceId }}>
              Zahlung von Hand eintragen
            </Link>
          )}
          {ratenMoeglich && (
            <Link className="btn" to="/rechnungen/$id/raten" params={{ id: invoiceId }}>
              Ratenzahlung vereinbaren
            </Link>
          )}
        </div>
      )}
    </section>
  );
}

export type WriteOffRow = Awaited<ReturnType<typeof getInvoiceDetail>>["writeOffs"][number];

/**
 * Rest ausbuchen (§ 17 UStG): Skonto, das der Kunde abgezogen hat, oder ein Forderungsausfall, etwa bei Insolvenz.
 * Mindert Erlöse und Umsatzsteuer; mit einer Zahlung zusammen geht es im Bankabgleich („Rest als Skonto“). Selten, deshalb
 * ein eingeklappter Abschnitt mit dem offenen Betrag in der Überschrift (`RestAusbuchen`, #2113); die Ausbuchungen stehen in
 * einer eigenen Karte. Zwei Meldungen: Die zum Aufheben gehört in die Karte, die zum Ausbuchen ins Formular, solange es noch steht.
 */
export const useAusbuchen = () => ({ zeilen: useAction(), formular: useAction() });

export type Ausbuchen = ReturnType<typeof useAusbuchen>;

export function Ausbuchungen({
  ausbuchbar,
  writeOffs,
  aktionen: { zeilen, formular },
}: {
  /** Offen, gemindert um offene Korrekturen (#2136): so viel lässt sich höchstens ausbuchen */
  ausbuchbar: number;
  writeOffs: WriteOffRow[];
  aktionen: Ausbuchen;
}) {
  if (writeOffs.length === 0) return null;
  return (
    <section className="card" aria-labelledby="writeoffs-heading">
      <h2 id="writeoffs-heading">Ausbuchungen</h2>
      <WriteOffRows
        writeOffs={writeOffs}
        busy={zeilen.busy || formular.busy}
        run={(work) => {
          // Nach dem Aufheben gilt „Ausgebucht.“ nicht mehr, auch nicht im Formular, das dann wieder erscheint
          formular.setNotice(null);
          return zeilen.run(work);
        }}
      />
      <NoticeBanner notice={zeilen.notice} />
      {/* Ohne Formular steht „Ausgebucht.“ hier, auch wenn eine offene Korrektur die Rechnung noch offen hält (#2136) */}
      {ausbuchbar <= 0 && <NoticeBanner notice={formular.notice} />}
    </section>
  );
}

/** Die Ausbuchungen der Rechnung; eine ohne Zahlung lässt sich nach Rückfrage aufheben */
function WriteOffRows({ writeOffs, busy, run }: { writeOffs: WriteOffRow[]; busy: boolean; run: ReturnType<typeof useAction>["run"] }) {
  const router = useRouter();
  const reverseFn = useServerFn(reverseWriteOffFn);
  const [reversing, setReversing] = useState<WriteOffRow | null>(null);
  return (
    <>
      <ConfirmDialog
        open={reversing !== null}
        title="Ausbuchung aufheben?"
        confirmLabel="Ausbuchung aufheben"
        danger
        facts={
          reversing
            ? [
                { label: "Art", value: WRITE_OFF_KINDS[reversing.kind] },
                { label: "Betrag", value: formatEuro(reversing.amount), strong: true },
              ]
            : []
        }
        onConfirm={() => {
          if (!reversing) return;
          const { id } = reversing;
          void run(async () => {
            await reverseFn({ data: id });
            await router.invalidate();
          });
        }}
        onClose={() => setReversing(null)}
      >
        <p>Haben erzeugt dafür eine Gegenbuchung. Der Betrag ist danach wieder offen, Erlöse und Umsatzsteuer werden entsprechend korrigiert.</p>
      </ConfirmDialog>
      {writeOffs.map((w) => (
        <div key={w.id} className="history-row">
          <span style={{ textDecoration: w.reversed ? "line-through" : undefined }}>
            {WRITE_OFF_KINDS[w.kind]} vom {formatDate(w.date)}
          </span>
          <span className="small muted">
            {w.reversed ? "aufgehoben" : formatEuro(w.amount)}{" "}
            {!w.reversed &&
              (w.transactionId ? (
                "· mit der Zahlung im Bankabgleich aufheben"
              ) : w.cashEntryId ? (
                "· mit der Bareinnahme im Kassenbuch stornieren"
              ) : (
                <button type="button" className="link-button" disabled={busy} onClick={() => setReversing(w)}>
                  Aufheben
                </button>
              ))}
          </span>
        </div>
      ))}
    </>
  );
}

/**
 * Formular zum Ausbuchen, zugeklappt. Abgeschickt wird es nur aufgeklappt, denn der Knopf steht darin; ein Fehler am Feld
 * erscheint also nie im zugeklappten Abschnitt
 */
export function RestAusbuchen({
  invoiceId,
  open,
  gemindert,
  action,
}: {
  invoiceId: string;
  /** Höchstens ausbuchbar; mit offener Korrektur weniger als offen (`gemindert`) */
  open: number;
  gemindert: boolean;
  action: ReturnType<typeof useAction>;
}) {
  const router = useRouter();
  const writeOffFn = useServerFn(writeOffRest);
  const [offen, setOffen] = useState(false);
  const [kind, setKind] = useState<"skonto" | "forderungsausfall">("forderungsausfall");
  const [amount, setAmount] = useState(formatDecimal(open));
  const today = useHeute();
  const [date, setDate] = useState(today);
  const parsed = parseEuro(amount);
  const pruefung = useSubmitCheck(ausbuchenFehler({ betrag: amount, offen: open, datum: date, nachKorrekturen: gemindert }));

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!pruefung.check() || parsed === null) return;
    void action.run(async () => {
      await writeOffFn({ data: { kind, invoiceId, date, amount: parsed, ausbuchbar: open } });
      // Sonst buchte ein zweiter Klick denselben Teil noch einmal aus, sobald der neue Rest dasteht
      setAmount("");
      // Bis der neue Rest dasteht: Ohne `sync` wäre der Knopf vorher wieder frei
      await router.invalidate({ sync: true });
    }, "Ausgebucht.");
  }

  return (
    <EinklappAbschnitt
      id="writeoff-heading"
      titel="Rest ausbuchen"
      kurz={`${gemindert ? "Nach Korrekturen" : "Offen"}: ${formatEuro(open)}`}
      offen={offen}
      onOffen={setOffen}
      ebene={2}
    >
      <form ref={pruefung.form} noValidate className="stack" style={{ gap: 10 }} onSubmit={onSubmit}>
        <p className="small muted" style={{ margin: 0 }}>
          Ausbuchen mindert Erlöse und Umsatzsteuer anteilig je Steuersatz (§ 17 UStG), bei Soll-Versteuerung in der Voranmeldung des Monats der Ausbuchung. Hat
          der Kunde Skonto abgezogen, geht es mit der Zahlung zusammen im Bankabgleich oder bei einer Barzahlung im Kassenbuch.
        </p>
        {gemindert && (
          <p className="small muted" style={{ margin: 0 }}>
            Eine offene Korrektur hat das Entgelt schon gemindert. Ausbuchen lässt sich deshalb höchstens {formatEuro(open)}.
          </p>
        )}
        <div className="form-grid">
          <Field label="Art">
            {(control) => (
              <select {...control} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                <option value="forderungsausfall">{WRITE_OFF_KINDS.forderungsausfall} (uneinbringlich)</option>
                <option value="skonto">{WRITE_OFF_KINDS.skonto}</option>
              </select>
            )}
          </Field>
          <Field label="Datum" error={pruefung.error("datum")}>
            {(control) => <DatumFeld {...control} value={date} onChange={(wert) => setDate(wert)} required />}
          </Field>
          <Field label="Betrag" error={pruefung.error("betrag")}>
            {(control) => <input {...control} className="amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />}
          </Field>
        </div>
        <NoticeBanner notice={action.notice} />
        <div className="actions">
          <button type="submit" className="btn" disabled={action.busy}>
            Ausbuchen
          </button>
        </div>
      </form>
    </EinklappAbschnitt>
  );
}
