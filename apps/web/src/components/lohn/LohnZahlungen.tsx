import { formatEuro, isValidIban } from "@haben/core";
import { Link, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useId, useState, type FormEvent } from "react";
import { meldungMitFokus } from "../../lib/fokus-woanders.ts";
import { nachPruefung } from "../../lib/felder-pruefen.ts";
import { formatDate, formatDateTime } from "../../lib/format.ts";
import { useAction } from "../../lib/use-action.ts";
import { createLohnTransferFn, type getLohnTransfer } from "../../server/functions/sepa.ts";
import { Icon } from "../Icon.tsx";
import { NoticeBanner } from "../NoticeBanner.tsx";
import { groupedIban, KontoUndDatum, ladeUeberweisung } from "../SepaDatei.tsx";

/*
 * Zahlungen vorbereiten (#2889): SEPA-Datei aus den festgeschriebenen Abrechnungen des Monats. Nichts ist vorausgewählt;
 * wer schon in einer Datei stand, ist kenntlich und bleibt bei „Alle auswählen“ draußen.
 */

type Data = Awaited<ReturnType<typeof getLohnTransfer>>;
type Zahlung = Data["abrechnungen"][number];

const schonVorbereitet = (z: Zahlung) => z.ueberweisungen.length > 0;

function Zeile(props: { zahlung: Zahlung; selected: boolean; onSelect: (on: boolean) => void }) {
  const { zahlung: z } = props;
  const letzte = z.ueberweisungen[0];
  const vermerk = useId();
  const warnung = useId();
  const hinweise = [letzte && vermerk, z.warning && warnung].filter(Boolean).join(" ");
  return (
    <div className="table-row transfer-cols">
      <div>
        <input
          type="checkbox"
          className="row-check"
          checked={props.selected && z.problem === null}
          disabled={z.problem !== null}
          onChange={(e) => props.onSelect(e.target.checked)}
          aria-label={`${z.name} überweisen`}
          aria-describedby={hinweise || undefined}
        />
      </div>
      <div className="small muted">{formatDate(z.zahltag)}</div>
      <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
        <span className="ellipsis">{z.name}</span>
        {letzte && (
          <>
            <span id={vermerk} className="small" style={{ color: "var(--warning-text)" }}>
              Überweisung erzeugt am {formatDateTime(letzte.createdAt)} ({formatEuro(letzte.amount)})
            </span>
            <a
              className="small"
              style={{ alignSelf: "flex-start", minHeight: 24 }}
              href={`/api/ueberweisung/${letzte.transferId}`}
              download
              aria-label={`Datei herunterladen für ${z.name}`}
            >
              Datei herunterladen
            </a>
          </>
        )}
      </div>
      <div className="small" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
        {z.problem ? (
          <span style={{ color: "var(--danger)" }}>
            {z.problem}
            {!isValidIban(z.iban) && (
              <>
                {" "}
                <Link to="/lohn/mitarbeiter/$id" params={{ id: z.employeeId }} style={{ whiteSpace: "nowrap" }} aria-label={`Zum Mitarbeiter ${z.name}`}>
                  Zum Mitarbeiter
                </Link>
              </>
            )}
          </span>
        ) : (
          <span className="mono">{groupedIban(z.iban)}</span>
        )}
        {z.warning && (
          <span id={warnung} style={{ display: "block", color: "var(--warning-text)" }} role="note">
            {z.warning}
          </span>
        )}
      </div>
      <div className="num">{formatEuro(z.amount)}</div>
    </div>
  );
}

function Auswahlzeile(props: { payable: Zahlung[]; chosen: number; total: number; busy: boolean; onSelectAll: (ids: string[]) => void }) {
  const neue = props.payable.filter((z) => !schonVorbereitet(z));
  return (
    <div className="actions" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
      <div className="actions" style={{ alignItems: "center" }}>
        <button type="button" className="btn" onClick={() => props.onSelectAll(neue.map((z) => z.payslipId))} disabled={neue.length === 0}>
          {neue.length < props.payable.length ? "Alle ohne Datei auswählen" : "Alle auswählen"}
        </button>
        <span className="small muted" aria-live="polite">
          {props.chosen} ausgewählt · {formatEuro(props.total)}
        </span>
      </div>
      <button type="submit" className="btn btn-primary" disabled={props.busy || props.chosen === 0}>
        SEPA-Datei erzeugen
      </button>
    </div>
  );
}

export function LohnZahlungen({ name, data }: { name: string; data: Data }) {
  const router = useRouter();
  const create = useServerFn(createLohnTransferFn);
  const { busy, notice, setNotice, run } = useAction();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const zahltag = data.abrechnungen[0]?.zahltag;
  // Nur die Eingabe im State: Die Karte steht schon, bevor etwas festgeschrieben ist, die Vorgabe kommt erst mit den Daten
  const [datum, setDatum] = useState<string | null>(null);
  const executionDate = datum ?? (zahltag && zahltag > data.today ? zahltag : data.today);
  if (data.abrechnungen.length === 0) return null;

  const payable = data.abrechnungen.filter((z) => z.problem === null);
  const chosen = payable.filter((z) => selected.has(z.payslipId));
  const total = chosen.reduce((sum, z) => sum + z.amount, 0);
  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    setSelected(next);
  };

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const bankAccountId = String(new FormData(event.currentTarget).get("account") ?? "");
    const knopf = event.currentTarget.querySelector('button[type="submit"]');
    const created: { file?: { id: string; filename: string } } = {};
    const ok = await run(async () => {
      created.file = await create({ data: { bankAccountId, executionDate, abrechnungen: chosen.map(({ payslipId, iban }) => ({ payslipId, iban })) } });
    });
    if (!ok || !created.file) return;
    const { id, filename } = created.file;
    ladeUeberweisung(id, filename);
    setSelected(new Set());
    await router.invalidate();
    // Ohne Auswahl bleibt der Knopf gesperrt: Der Fokus geht auf die Meldung (DESIGN.md, Gesperrte Knöpfe)
    setNotice(meldungMitFokus(`${filename} erzeugt: ${chosen.length} Überweisung${chosen.length === 1 ? "" : "en"} über ${formatEuro(total)}.`, knopf));
  }

  return (
    <form noValidate className="card" onSubmit={nachPruefung(onSubmit)} aria-labelledby="zahlungen-heading">
      <h2 id="zahlungen-heading" style={{ margin: 0 }}>
        Zahlungen vorbereiten
      </h2>
      <p className="small muted" style={{ margin: 0 }}>
        SEPA-Datei für {name} erzeugen und im Online-Banking hochladen; erst dort geht das Geld raus. Die Abbuchung ordnest du im{" "}
        <Link to="/bank">Bankabgleich</Link> als „Lohn/Gehalt an Mitarbeiter“ zu.
      </p>
      {data.accounts.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          Für eine Überweisung braucht Haben das Konto, von dem sie abgeht. Lege es unter <Link to="/bank">Bank</Link> an.
        </p>
      ) : (
        <>
          {data.nurNochOffen !== null && data.nurNochOffen > 0 && (
            <div className="banner" role="note">
              <Icon name="alert" />
              <span>
                Für {name} sind laut Buchhaltung nur noch {formatEuro(data.nurNochOffen)} Lohn offen. Prüfe vor dem Überweisen, was schon bezahlt ist.
              </span>
            </div>
          )}
          {data.nurNochOffen === 0 && (
            <div className="banner banner-info" role="note">
              <Icon name="info" />
              <span>Laut Buchhaltung ist der Lohn für {name} bereits bezahlt.</span>
            </div>
          )}
          <KontoUndDatum accounts={data.accounts} today={data.today} executionDate={executionDate} onExecutionDate={setDatum} />
          <div className="table">
            <div className="table-row head transfer-cols">
              <div />
              <div>Zahltag</div>
              <div>Name</div>
              <div>Konto</div>
              <div className="num">Betrag</div>
            </div>
            {data.abrechnungen.map((z) => (
              <Zeile key={z.payslipId} zahlung={z} selected={selected.has(z.payslipId)} onSelect={(on) => toggle(z.payslipId, on)} />
            ))}
          </div>
          <Auswahlzeile payable={payable} chosen={chosen.length} total={total} busy={busy} onSelectAll={(ids) => setSelected(new Set(ids))} />
        </>
      )}
      <NoticeBanner notice={notice} />
    </form>
  );
}
