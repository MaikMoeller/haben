import { tabTitel } from "../../lib/tab-titel.ts";
import { compactIban, formatEuro, skontoOffer } from "@haben/core";
import { Link, createFileRoute, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import { NoticeBanner } from "../../components/NoticeBanner.tsx";
import { formatDate, formatDateTime } from "../../lib/format.ts";
import { useAction } from "../../lib/use-action.ts";
import { createSepaTransferFn, getTransferPage } from "../../server/functions/sepa.ts";
import { groupedIban, KontoUndDatum, ladeUeberweisung } from "../../components/SepaDatei.tsx";
import { Zahlungsaufstellung } from "../../components/Zahlungsaufstellung.tsx";
import { menueGruppe } from "../../lib/menue-gruppe.ts";
import { meldungMitFokus } from "../../lib/fokus-woanders.ts";
import { nachPruefung } from "../../lib/felder-pruefen.ts";

export const Route = createFileRoute("/_app/ueberweisungen")({
  loader: () => getTransferPage(),
  head: () => ({ meta: [{ title: tabTitel("Überweisungen") }] }),
  component: TransferPage,
});

type Data = Awaited<ReturnType<typeof getTransferPage>>;
type Candidate = Data["candidates"][number];

function TransferPage() {
  const data = Route.useLoaderData();
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">{menueGruppe("/ueberweisungen")}</div>
          <h1>Überweisungen</h1>
        </div>
      </div>
      <div className="muted small" style={{ maxWidth: 760 }}>
        <ol style={{ margin: "0 0 8px", paddingLeft: 20 }}>
          <li>
            Konto, Ausführungsdatum und offene <Link to="/belege">Belege</Link> auswählen.
          </li>
          <li>Datei erzeugen: Haben legt sie im SEPA-Format (pain.001) an und lädt sie herunter.</li>
          <li>Die Datei im Online-Banking hochladen. Erst dort geht das Geld raus.</li>
        </ol>
        <p style={{ margin: 0 }}>
          Gebucht wird dabei nichts: Bezahlt ist ein Beleg erst, wenn der <Link to="/bank">Bankabgleich</Link> die Abbuchung zuordnet. Die Referenz jeder
          Überweisung hilft ihm dabei.
        </p>
      </div>
      <TransferForm data={data} />
      <TransferFiles data={data} />
    </>
  );
}

function TransferForm({ data }: { data: Data }) {
  const router = useRouter();
  const create = useServerFn(createSepaTransferFn);
  const { busy, notice, setNotice, run } = useAction();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [skonto, setSkonto] = useState<Set<string>>(new Set());
  const [executionDate, setExecutionDate] = useState(data.today);
  const payable = data.candidates.filter((c) => c.problem === null);
  const offer = (c: Candidate) => (c.documentDate ? skontoOffer(c.skontoTerms, c.documentDate, executionDate, c.zahlbetrag) : null);
  const amountOf = (c: Candidate) => c.zahlbetrag - (skonto.has(c.documentId) ? (offer(c)?.amount ?? 0) : 0);
  const chosen = payable.filter((c) => selected.has(c.documentId));
  const total = chosen.reduce((sum, c) => sum + amountOf(c), 0);

  const toggle = (set: Set<string>, id: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  };

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const bankAccountId = String(new FormData(event.currentTarget).get("account") ?? "");
    const knopf = event.currentTarget.querySelector('button[type="submit"]');
    const created: { file?: { id: string; filename: string } } = {};
    const ok = await run(async () => {
      created.file = await create({
        data: {
          bankAccountId,
          executionDate,
          items: chosen.map((c) => ({ documentId: c.documentId, iban: c.iban ?? "", skonto: skonto.has(c.documentId) && offer(c) !== null })),
        },
      });
    });
    if (!ok || !created.file) return;
    const { id, filename } = created.file;
    ladeUeberweisung(id, filename);
    setSelected(new Set());
    setSkonto(new Set());
    await router.invalidate();
    // Ohne Auswahl bleibt der Knopf gesperrt: Der Fokus geht auf die Meldung (DESIGN.md, Gesperrte Knöpfe)
    setNotice(meldungMitFokus(`${filename} erzeugt: ${chosen.length} Überweisung${chosen.length === 1 ? "" : "en"} über ${formatEuro(total)}.`, knopf));
  }

  if (data.accounts.length === 0) {
    return (
      <section className="card">
        <p className="muted" style={{ margin: 0 }}>
          Für eine Überweisung braucht Haben das Konto, von dem sie abgeht. Lege es unter <Link to="/bank">Bank</Link> an.
        </p>
      </section>
    );
  }

  return (
    <form noValidate className="card" onSubmit={nachPruefung(onSubmit)} aria-label="SEPA-Überweisung erzeugen">
      <h2 style={{ margin: 0, fontSize: 16 }}>Offene Belege</h2>
      <KontoUndDatum accounts={data.accounts} today={data.today} executionDate={executionDate} onExecutionDate={setExecutionDate} />
      {data.candidates.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          Keine offenen Belege, die per Bank zu bezahlen sind; neue legst du unter <Link to="/belege">Belege</Link> ab.
        </p>
      ) : (
        <div className="table">
          <div className="table-row head transfer-cols">
            <div />
            <div>Fällig</div>
            <div>Lieferant</div>
            <div>Konto</div>
            <div className="num">Betrag</div>
          </div>
          {data.candidates.map((c) => (
            <CandidateRow
              key={c.documentId}
              candidate={c}
              selected={selected.has(c.documentId)}
              onSelect={(on) => setSelected(toggle(selected, c.documentId, on))}
              skonto={skonto.has(c.documentId)}
              onSkonto={(on) => setSkonto(toggle(skonto, c.documentId, on))}
              offer={offer(c)}
              amount={amountOf(c)}
            />
          ))}
        </div>
      )}
      <div className="actions" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
        <div className="actions" style={{ alignItems: "center" }}>
          <button type="button" className="btn" onClick={() => setSelected(new Set(payable.map((c) => c.documentId)))} disabled={payable.length === 0}>
            Alle auswählen
          </button>
          <span className="small muted" aria-live="polite">
            {chosen.length} ausgewählt · {formatEuro(total)}
          </span>
        </div>
        <button type="submit" className="btn btn-primary" disabled={busy || chosen.length === 0}>
          SEPA-Datei erzeugen
        </button>
      </div>
      <NoticeBanner notice={notice} />
    </form>
  );
}

function CandidateRow(props: {
  candidate: Candidate;
  selected: boolean;
  onSelect: (on: boolean) => void;
  skonto: boolean;
  onSkonto: (on: boolean) => void;
  offer: ReturnType<typeof skontoOffer>;
  amount: number;
}) {
  const { candidate: c, offer } = props;
  const name = c.supplierName || "Beleg";
  const label = `${name} ${c.invoiceNumber}`.trim();
  const last = c.transfers[0];
  const weitere = c.bankverbindungen.some((b) => !b.bevorzugt && compactIban(b.iban) === c.iban);
  return (
    <div className="table-row transfer-cols">
      <div>
        <input
          type="checkbox"
          className="row-check"
          checked={props.selected && c.problem === null}
          disabled={c.problem !== null}
          onChange={(e) => props.onSelect(e.target.checked)}
          aria-label={`${label} überweisen`}
        />
      </div>
      <div className="small muted">{c.dueDate ? formatDate(c.dueDate) : c.documentDate ? formatDate(c.documentDate) : "–"}</div>
      <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
        <Link to="/belege/$id" params={{ id: c.documentId }} className="ellipsis">
          {name}
        </Link>
        <span className="small muted ellipsis">{c.invoiceNumber || "ohne Rechnungsnummer"}</span>
        {c.empfaenger !== c.supplierName && <span className="small">Empfänger: {c.empfaenger}</span>}
        {last && (
          <span className="small muted">
            Überweisung erzeugt am {formatDateTime(last.createdAt)} ({formatEuro(last.amount)})
          </span>
        )}
        {c.aufstellung && (
          <div className="small">
            <Zahlungsaufstellung {...c.aufstellung} name={`Beträge der Rechnung ${label}`} />
          </div>
        )}
        {offer && (
          <label className="checkbox">
            <input type="checkbox" checked={props.skonto} disabled={c.problem !== null} onChange={(e) => props.onSkonto(e.target.checked)} />
            <span className="small">
              {(offer.term.percent / 100).toLocaleString("de-DE", { minimumFractionDigits: 2 })} % Skonto bis {formatDate(offer.until)} abziehen (
              {formatEuro(offer.amount)})
            </span>
          </label>
        )}
      </div>
      <div className="small" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
        {c.problem ? (
          <span style={{ color: "var(--danger)" }}>
            {c.problem}
            {c.ibanDecisionNeeded && (
              <>
                {" "}
                <Link to="/belege/$id" params={{ id: c.documentId }} aria-label={`${label}: am Beleg entscheiden`}>
                  Zum Beleg
                </Link>
              </>
            )}
            {c.problemImBankabgleich && (
              <>
                {" "}
                <Link to="/bank">Zum Bankabgleich</Link>
              </>
            )}
          </span>
        ) : (
          <>
            <span className="mono">{groupedIban(c.iban!)}</span>
            <span className="muted" style={{ display: "block" }}>
              aus {c.ibanSource === "kontakt" ? "dem Kontakt" : "der E-Rechnung"}
              {weitere && ", nicht die bevorzugte"}
            </span>
          </>
        )}
        {c.warning && (
          <span style={{ display: "block", color: "var(--warning-text)" }} role="note">
            {c.warning}
          </span>
        )}
      </div>
      <div className="num">
        {formatEuro(c.zahlbetrag === 0 ? c.open : props.amount)}
        {props.amount !== c.zahlbetrag && (
          <span className="small muted" style={{ display: "block" }}>
            statt {formatEuro(c.zahlbetrag)}
          </span>
        )}
      </div>
    </div>
  );
}

function TransferFiles({ data }: { data: Data }) {
  if (data.transfers.length === 0) return null;
  return (
    <section className="card" aria-label="Erzeugte Dateien">
      <h2 style={{ margin: 0, fontSize: 16 }}>Erzeugte Dateien</h2>
      <div className="table">
        <div className="table-row head sepa-file-cols">
          <div>Erzeugt</div>
          <div>Ausführung</div>
          <div>Konto</div>
          <div className="num">Betrag</div>
          <div />
        </div>
        {data.transfers.map((t) => (
          <div key={t.id} className="table-row sepa-file-cols">
            <div className="small muted">{formatDateTime(t.createdAt)}</div>
            <div className="small">{formatDate(t.executionDate)}</div>
            <div className="small" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
              {t.accountName}
              <span className="muted" style={{ display: "block" }}>
                {t.lohn && "Lohn · "}
                {t.numberOfTransactions} Überweisung{t.numberOfTransactions === 1 ? "" : "en"}
              </span>
            </div>
            <div className="num">{formatEuro(t.controlSum)}</div>
            <div style={{ justifySelf: "end" }}>
              <a className="btn btn-sm" href={`/api/ueberweisung/${t.id}`} download={`${t.messageId}.xml`} aria-label={`${t.messageId}.xml herunterladen`}>
                Herunterladen
              </a>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
