import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod/mini";
import { Field } from "../../components/Field.tsx";
import { Icon } from "../../components/Icon.tsx";
import { Select } from "../../components/Select.tsx";
import { menueGruppe } from "../../lib/menue-gruppe.ts";
import { tabTitel } from "../../lib/tab-titel.ts";
import { getKontoauszuege } from "../../server/functions/bank-auszuege.ts";
import styles from "../../styles/auswertungen.css?url";
import { AuszugDialog } from "./-bank-auszug-dialog.tsx";
import { AuszugListe, type AuszugZeile } from "./-bank-auszug-liste.tsx";

/* Kontoauszüge eines Kontos (#2546): Datei hochladen, ihre Umsätze wählen und festschreiben */

export const Route = createFileRoute("/_app/bank_/auszuege")({
  validateSearch: z.object({ konto: z.optional(z.uuid()) }),
  loaderDeps: ({ search }) => ({ konto: search.konto }),
  loader: ({ deps }) => getKontoauszuege({ data: { konto: deps.konto } }),
  head: () => ({ meta: [{ title: tabTitel("Kontoauszüge") }], links: [{ rel: "stylesheet", href: styles }] }),
  component: KontoauszuegePage,
});

function KontoauszuegePage() {
  const data = Route.useLoaderData();
  const navigate = useNavigate({ from: "/bank/auszuege" });
  // "neu": Dialog zum Hochladen; ein Auszug: derselbe Dialog zum Bearbeiten seines Entwurfs
  const [dialog, setDialog] = useState<"neu" | AuszugZeile | null>(null);
  const konto = data.accounts.find((a) => a.id === data.accountId);
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">{menueGruppe("/bank")}</div>
          <h1>Kontoauszüge</h1>
        </div>
        <div className="actions">
          <Link className="btn" to="/bank" search={konto ? { konto: konto.id } : {}}>
            Zur Bank
          </Link>
          {konto && (
            <button type="button" className="btn btn-primary" onClick={() => setDialog("neu")}>
              <Icon name="upload" size={16} />
              Auszug hochladen
            </button>
          )}
        </div>
      </div>

      {!konto ? (
        <p className="muted">
          Ohne Konto gibt es keine Kontoauszüge. Ein Konto legst du unter{" "}
          <Link to="/einstellungen" search={{ bereich: "bank" }}>
            Einstellungen › Bank
          </Link>{" "}
          an.
        </p>
      ) : (
        <>
          {data.accounts.length > 1 && (
            <Field label="Konto">
              {(control) => (
                <Select
                  {...control}
                  value={konto.id}
                  options={data.accounts.map((a) => ({ value: a.id, label: a.name }))}
                  onChange={(value) => void navigate({ search: { konto: value } })}
                />
              )}
            </Field>
          )}
          <AuszugListe konto={konto.name} auszuege={data.auszuege} onNeu={() => setDialog("neu")} onBearbeiten={setDialog} />
          {dialog && <AuszugDialog konto={konto} auszug={dialog === "neu" ? null : dialog} auszuege={data.auszuege} onClose={() => setDialog(null)} />}
        </>
      )}
    </>
  );
}
