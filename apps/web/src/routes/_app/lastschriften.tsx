import { tabTitel } from "../../lib/tab-titel.ts";
import { formatEuro } from "@haben/core";
import { Link, createFileRoute, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import { z } from "zod/mini";
import { ConfirmDialog } from "../../components/ConfirmDialog.tsx";
import { FilterLeiste, zaehlerText } from "../../components/ListenFilter.tsx";
import { NoticeBanner } from "../../components/NoticeBanner.tsx";
import { formatDate, formatDateTime, groupedIban } from "../../lib/format.ts";
import { auswahlText, rueckfrage } from "../../lib/lastschrift-auswahl.ts";
import { isoDatum } from "../../lib/listen-zeitraum.ts";
import { useAction } from "../../lib/use-action.ts";
import { createDirectDebitFileFn, getDirectDebitPage } from "../../server/functions/sepa.ts";
import { Field } from "../../components/Field.tsx";
import { Select } from "../../components/Select.tsx";
import { menueGruppe } from "../../lib/menue-gruppe.ts";
import { nachPruefung } from "../../lib/felder-pruefen.ts";

export const Route = createFileRoute("/_app/lastschriften")({
  validateSearch: z.object({
    /** Einzugstag (JJJJ-MM-TT) */
    // Ein Unsinn aus der Adresse filtert nicht
    einzug: z.catch(z.optional(isoDatum), undefined),
    verfahren: z.catch(z.optional(z.enum(["CORE", "B2B"])), undefined),
  }),
  loader: () => getDirectDebitPage(),
  head: () => ({ meta: [{ title: tabTitel("Lastschriften") }] }),
  component: DirectDebitPage,
});

type Data = Awaited<ReturnType<typeof getDirectDebitPage>>;
type Candidate = Data["candidates"][number];

const SCHEME_LABEL = { CORE: "CORE (Basis)", B2B: "B2B (Firmen)" } as const;

const SEQUENCE_LABEL = { FRST: "Erstlastschrift", RCUR: "Folgelastschrift" } as const;

function DirectDebitPage() {
  const data = Route.useLoaderData();
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">{menueGruppe("/lastschriften")}</div>
          <h1>Lastschriften</h1>
        </div>
      </div>
      <div className="muted small" style={{ maxWidth: 760 }}>
        <ol style={{ margin: "0 0 8px", paddingLeft: 20 }}>
          <li>
            Konto und fällige <Link to="/rechnungen">Rechnungen</Link> mit Zahlungsart Lastschrift auswählen.
          </li>
          <li>
            Datei erzeugen: Haben legt sie im SEPA-Format (pain.008) an und lädt sie herunter. CORE und B2B sowie mehr als 500 Lastschriften ergeben mehrere
            Dateien.
          </li>
          <li>Jede Datei im Online-Banking hochladen. Erst dort zieht die Bank das Geld ein.</li>
        </ol>
        <p style={{ margin: 0 }}>
          Gebucht wird dabei nichts: Bezahlt ist eine Rechnung erst, wenn der <Link to="/bank">Bankabgleich</Link> die Gutschrift zuordnet.
        </p>
      </div>
      <DirectDebitForm data={data} />
      <DirectDebitFiles data={data} />
    </>
  );
}

/** Lädt die erzeugte Datei herunter, ohne die Seite zu verlassen */
function download(id: string, filename: string) {
  const link = document.createElement("a");
  link.href = `/api/lastschrift/${id}`;
  link.download = filename;
  link.click();
}

/** Auswahl der Rechnungen; gezählt und eingezogen wird nur, was der Filter gerade zeigt */
function useSelection(candidates: Candidate[], shown: Candidate[]) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const collectable = shown.filter((c) => c.problem === null);
  const chosen = collectable.filter((c) => selected.has(c.invoiceId));
  return {
    collectable,
    selected,
    chosen,
    /** Gewählt, aber vom Filter ausgeblendet */
    hidden: candidates.filter((c) => c.problem === null && selected.has(c.invoiceId) && !shown.includes(c)).length,
    toggle(id: string, on: boolean) {
      const next = new Set(selected);
      if (on) next.add(id);
      else next.delete(id);
      setSelected(next);
    },
    selectAll: () => setSelected(new Set([...selected, ...collectable.map((c) => c.invoiceId)])),
    clear: () => setSelected(new Set()),
  };
}

function CandidateFilter({ candidates, shown }: { candidates: Candidate[]; shown: number }) {
  const { einzug = "", verfahren = "" } = Route.useSearch();
  const navigate = Route.useNavigate();
  const days = [...new Set([...candidates.map((c) => c.collectionDate), ...(einzug ? [einzug] : [])])].sort();
  // Nur Verfahren mit Einträgen, das gewählte bleibt stehen (DESIGN.md › Filter über Listen)
  const schemes = (["CORE", "B2B"] as const).filter((s) => s === verfahren || candidates.some((c) => c.scheme === s));
  const set = (change: { einzug?: string; verfahren?: "CORE" | "B2B" }) => void navigate({ search: (s) => ({ ...s, ...change }), resetScroll: false });
  return (
    <FilterLeiste label="Lastschriften filtern" zaehler={zaehlerText(shown, candidates.length, ["Rechnung", "Rechnungen"])}>
      <Field label="Einzugstag" hideLabel className="filter-lastschrift">
        {(control) => (
          <Select
            {...control}
            value={einzug}
            options={[{ value: "", label: "Alle Einzugstage" }, ...days.map((d) => ({ value: d, label: `Einzug ${formatDate(d)}` }))]}
            onChange={(value) => set({ einzug: value || undefined })}
          />
        )}
      </Field>
      <Field label="Verfahren" hideLabel className="filter-lastschrift">
        {(control) => (
          <Select
            {...control}
            value={verfahren}
            options={[{ value: "", label: "Alle Verfahren" }, ...schemes.map((s) => ({ value: s, label: SCHEME_LABEL[s] }))]}
            onChange={(value) => set({ verfahren: value === "CORE" || value === "B2B" ? value : undefined })}
          />
        )}
      </Field>
    </FilterLeiste>
  );
}

function createdText(files: { filename: string }[], count: number, total: number): string {
  const debits = `${count.toLocaleString("de-DE")} Lastschrift${count === 1 ? "" : "en"} über ${formatEuro(total)}`;
  if (files.length === 1) return `${files[0]!.filename} erzeugt: ${debits}.`;
  return `${files.length} Dateien erzeugt: ${debits}. Lade jede im Online-Banking hoch. Falls dein Browser nicht alle geladen hat, stehen sie unter „Erzeugte Dateien“.`;
}

/** Stand der Seite beim Absenden; den offenen Betrag je Rechnung liest der Server beim Erzeugen neu */
type PendingRequest = { account: Data["accounts"][number]; chosen: Candidate[]; total: number };

function ConfirmCreate({ request, onConfirm, onClose }: { request: PendingRequest; onConfirm: () => void; onClose: () => void }) {
  const { title, confirmLabel, facts, consequences } = rueckfrage(request.chosen, request.total, request.account);
  return (
    <ConfirmDialog open title={title} confirmLabel={confirmLabel} facts={facts} onConfirm={onConfirm} onClose={onClose}>
      {consequences.map((text) => (
        <p key={text}>{text}</p>
      ))}
    </ConfirmDialog>
  );
}

function DirectDebitForm({ data }: { data: Data }) {
  const router = useRouter();
  const create = useServerFn(createDirectDebitFileFn);
  const { busy, notice, setNotice, run } = useAction();
  const { einzug, verfahren } = Route.useSearch();
  const shown = data.candidates.filter((c) => (!einzug || c.collectionDate === einzug) && (!verfahren || c.scheme === verfahren));
  const { collectable, selected, chosen, hidden, toggle, selectAll, clear } = useSelection(data.candidates, shown);
  const total = chosen.reduce((sum, c) => sum + c.open, 0);
  const [pending, setPending] = useState<PendingRequest | null>(null);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const bankAccountId = new FormData(event.currentTarget).get("account");
    const account = data.accounts.find((a) => a.id === bankAccountId);
    if (account) setPending({ account, chosen, total });
  }

  async function createFiles({ account, chosen, total }: PendingRequest) {
    const created: { files?: { id: string; filename: string }[] } = {};
    const ok = await run(async () => {
      created.files = await create({ data: { bankAccountId: account.id, invoiceIds: chosen.map((c) => c.invoiceId) } });
    });
    if (!ok || !created.files) return;
    for (const { id, filename } of created.files) download(id, filename);
    clear();
    await router.invalidate();
    // Der Auslöser ist jetzt gesperrt: Der Fokus geht auf das Ergebnis
    setNotice({ tone: "ok", text: createdText(created.files, chosen.length, total), fokus: true });
  }

  if (data.accounts.length === 0) {
    return (
      <section className="card">
        <p className="muted" style={{ margin: 0 }}>
          Für eine Lastschrift braucht Haben das Konto, auf dem der Betrag eingeht. Lege es unter <Link to="/bank">Bank</Link> an.
        </p>
      </section>
    );
  }

  return (
    <form noValidate className="card" onSubmit={nachPruefung(onSubmit)} aria-label="SEPA-Lastschrift erzeugen">
      <h2 style={{ margin: 0, fontSize: 16 }}>Fällige Rechnungen</h2>
      <div className="form-grid">
        <Field label="Konto, auf das das Geld kommt (Gläubigerkonto)">
          {(control) => (
            <select {...control} name="account" defaultValue={data.accounts.find((a) => a.purpose === "geschaeft")?.id ?? data.accounts[0]!.id}>
              {data.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} · {groupedIban(a.iban)}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      {data.candidates.length > 0 && <CandidateFilter candidates={data.candidates} shown={shown.length} />}
      {data.candidates.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          Keine offenen Rechnungen mit Zahlungsart Lastschrift.
        </p>
      ) : shown.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          Keine Rechnung passt zum Filter. <Link to="/lastschriften">Filter zurücksetzen</Link>
        </p>
      ) : (
        <CandidateTable candidates={shown} selected={selected} onSelect={toggle} />
      )}
      <div className="actions" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
        <div className="actions">
          <button type="button" className="btn" onClick={selectAll} disabled={collectable.length === 0}>
            Alle auswählen
          </button>
          <span className="small muted" aria-live="polite">
            {auswahlText(chosen, total, hidden)}
          </span>
        </div>
        <button type="submit" className="btn btn-primary" disabled={busy || chosen.length === 0}>
          Lastschriftdatei erzeugen
        </button>
      </div>
      <NoticeBanner notice={notice} />
      {pending && <ConfirmCreate request={pending} onConfirm={() => void createFiles(pending)} onClose={() => setPending(null)} />}
    </form>
  );
}

function CandidateTable({ candidates, selected, onSelect }: { candidates: Candidate[]; selected: Set<string>; onSelect: (id: string, on: boolean) => void }) {
  return (
    <div className="table">
      <div className="table-row head transfer-cols">
        <div />
        <div>Einzug</div>
        <div>Kunde</div>
        <div>Mandat</div>
        <div className="num">Betrag</div>
      </div>
      {candidates.map((c) => (
        <CandidateRow key={c.invoiceId} candidate={c} selected={selected.has(c.invoiceId)} onSelect={(on) => onSelect(c.invoiceId, on)} />
      ))}
    </div>
  );
}

function CandidateRow({ candidate: c, selected, onSelect }: { candidate: Candidate; selected: boolean; onSelect: (on: boolean) => void }) {
  const label = `${c.customerName} ${c.number}`.trim();
  return (
    <div className="table-row transfer-cols">
      <div>
        <input
          type="checkbox"
          className="row-check"
          checked={selected && c.problem === null}
          disabled={c.problem !== null}
          onChange={(e) => onSelect(e.target.checked)}
          aria-label={`${label} einziehen`}
        />
      </div>
      <div className="small">
        {formatDate(c.collectionDate)}
        {c.collectionDate !== c.dueDate && (
          <span className="muted" style={{ display: "block" }}>
            fällig {formatDate(c.dueDate)}
          </span>
        )}
      </div>
      <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
        <Link to="/rechnungen/$id" params={{ id: c.invoiceId }} className="ellipsis">
          {c.customerName || "Rechnung"}
        </Link>
        <span className="small muted ellipsis">Rechnung {c.number}</span>
        <span className="small muted nur-handy">Einzug {formatDate(c.collectionDate)}</span>
      </div>
      <div className="small" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
        {c.problem ? (
          <span style={{ color: "var(--danger-ink)" }}>{c.problem}</span>
        ) : (
          <>
            <span className="mono">{c.mandateReference}</span>
            <span className="muted" style={{ display: "block" }}>
              {c.scheme} · {SEQUENCE_LABEL[c.sequence]}
            </span>
          </>
        )}
      </div>
      <div className="num">{formatEuro(c.open)}</div>
    </div>
  );
}

function DirectDebitFiles({ data }: { data: Data }) {
  if (data.files.length === 0) return null;
  return (
    <section className="card" aria-label="Erzeugte Dateien">
      <h2 style={{ margin: 0, fontSize: 16 }}>Erzeugte Dateien</h2>
      <div className="table">
        <div className="table-row head sepa-file-cols">
          <div>Erzeugt</div>
          <div>Einzug</div>
          <div>Konto</div>
          <div className="num">Betrag</div>
          <div />
        </div>
        {data.files.map((f) => (
          <div key={f.id} className="table-row sepa-file-cols">
            <div className="small muted">{formatDateTime(f.createdAt)}</div>
            <div className="small">{f.collectionDate ? formatDate(f.collectionDate) : "–"}</div>
            <div className="small" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
              {f.accountName}
              <span className="muted" style={{ display: "block" }}>
                {f.numberOfTransactions} Lastschrift{f.numberOfTransactions === 1 ? "" : "en"} · {f.scheme}
              </span>
              <span className="muted nur-handy">Einzug {f.collectionDate ? formatDate(f.collectionDate) : "–"}</span>
              <span className="muted mono" style={{ display: "block" }}>
                {f.messageId}.xml
              </span>
            </div>
            <div className="num">{formatEuro(f.controlSum)}</div>
            <div style={{ justifySelf: "end" }}>
              <a className="btn btn-sm" href={`/api/lastschrift/${f.id}`} download={`${f.messageId}.xml`} aria-label={`${f.messageId}.xml herunterladen`}>
                Herunterladen
              </a>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
