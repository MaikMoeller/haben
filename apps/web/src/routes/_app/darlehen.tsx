import { tabTitel } from "../../lib/tab-titel.ts";
import { formatEuro, parseEuro, type DarlehenLaufzeit, type DarlehenZweck, type Darlehensgeber } from "@haben/core";
import { Link, createFileRoute, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import { DatumFeld } from "../../components/DatumFeld.tsx";
import { NoticeBanner } from "../../components/NoticeBanner.tsx";
import { ScrollTable } from "../../components/ScrollTable.tsx";
import { formatDate } from "../../lib/format.ts";
import { useAction } from "../../lib/use-action.ts";
import { useSubmitCheck } from "../../lib/use-submit-check.ts";
import { darlehenFehler } from "./-darlehen-pruefung.ts";
import { BankKostenstellenWahl, type BankKostenwahl } from "./-bank-kostenstellen.tsx";
import { kostenstellenText, passendesZinskonto, VorgabenDialog, zinskontoText, zinskontoWaehlbar, ZinskontoWahl } from "./-darlehen-vorgaben.tsx";
import { createLoanFn, getLoans } from "../../server/functions/darlehen.ts";
import styles from "../../styles/auswertungen.css?url";
import { Field } from "../../components/Field.tsx";
import { menueGruppe } from "../../lib/menue-gruppe.ts";

export const Route = createFileRoute("/_app/darlehen")({
  loader: () => getLoans(),
  head: () => ({ meta: [{ title: tabTitel("Darlehen") }], links: [{ rel: "stylesheet", href: styles }] }),
  component: DarlehenPage,
});

type Data = Awaited<ReturnType<typeof getLoans>>;

function DarlehenPage() {
  const data = Route.useLoaderData();
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">{menueGruppe("/darlehen")}</div>
          <h1>Darlehen</h1>
        </div>
      </div>
      <p className="muted small" style={{ margin: 0, maxWidth: 760 }}>
        Aufgenommene Darlehen mit Restschuld.
      </p>
      <div className="stack" style={{ gap: 16 }}>
        <Liste loans={data.loans} kostenstellen={data.kostenstellen} ownAccounts={data.ownAccounts} />
        <NeuesDarlehen data={data} />
      </div>
    </>
  );
}

function Liste({ loans, kostenstellen, ownAccounts }: Pick<Data, "loans" | "kostenstellen" | "ownAccounts">) {
  const [aendern, setAendern] = useState<Data["loans"][number] | null>(null);
  // Ohne aktive Kostenstelle gibt es nur noch eine gesetzte Vorgabe zu zeigen oder zu leeren
  const waehlbar = kostenstellen.some((k) => !k.archivedAt);
  const hatVorgabe = (l: Data["loans"][number]) => Boolean(l.defaultKost1Id || l.defaultKost2Id);
  const mitKostenstellen = waehlbar || loans.some(hatVorgabe);
  const mitZinskonto = loans.some((l) => zinskontoWaehlbar(ownAccounts, l));
  return (
    <section className="card" aria-labelledby="darlehen-heading">
      <h2 id="darlehen-heading" style={{ margin: 0, fontSize: 16 }}>
        Bestand
      </h2>
      <p className="muted small" style={{ margin: 0 }}>
        Auszahlung, Tilgung, Zinsen und Gebühren ordnest du im <Link to="/bank">Bankabgleich</Link> zu; eine Rate teilst du dort mit „Aufteilen“ in Tilgung,
        Zinsen und Gebühr. Tilgung und Auszahlung ändern den Gewinn nicht, Zinsen und Gebühren sind Schuldzinsen.
      </p>
      {loans.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          Hier stehen deine Darlehen mit Restschuld; das erste legst du unten im Formular „Darlehen anlegen“ an.
        </p>
      ) : (
        <ScrollTable className="report-table">
          <caption className="visually-hidden">Darlehen mit Bestand</caption>
          <thead>
            <tr>
              <th scope="col">Darlehen</th>
              <th scope="col">Konto</th>
              <th scope="col" className="num">
                Restschuld beim Anlegen
              </th>
              <th scope="col" className="num">
                Bestand
              </th>
              {mitKostenstellen && <th scope="col">Kostenstellen</th>}
              {mitZinskonto && <th scope="col">Zinskonto</th>}
              {(mitKostenstellen || mitZinskonto) && (
                <th scope="col">
                  <span className="visually-hidden">Aktionen</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {loans.map((l) => (
              <tr key={l.id}>
                <th scope="row">{l.name}</th>
                <td className="mono">
                  <Link to="/konten/$konto" params={{ konto: l.account }}>
                    {l.account}
                  </Link>
                </td>
                <td className="num">
                  {formatEuro(l.openingBalance)}
                  {l.openingDate ? ` am ${formatDate(l.openingDate)}` : ""}
                </td>
                <td className="num">{formatEuro(l.balance)}</td>
                {mitKostenstellen && <td>{kostenstellenText(kostenstellen, l)}</td>}
                {mitZinskonto && <td>{zinskontoText(ownAccounts, l.interestOwnAccountId)}</td>}
                {(mitKostenstellen || mitZinskonto) && (
                  <td>
                    {(waehlbar || hatVorgabe(l) || zinskontoWaehlbar(ownAccounts, l)) && (
                      <button type="button" className="btn btn-sm" aria-label={`Ändern: Vorgaben von ${l.name}`} onClick={() => setAendern(l)}>
                        Ändern
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </ScrollTable>
      )}
      {aendern && <VorgabenDialog loan={aendern} kostenstellen={kostenstellen} accounts={ownAccounts} onClose={() => setAendern(null)} />}
    </section>
  );
}

/** Eingaben und Absenden des Formulars „Darlehen anlegen“ */
function useNeuesDarlehen(data: Data) {
  const router = useRouter();
  const create = useServerFn(createLoanFn);
  const action = useAction();
  const [name, setName] = useState("");
  const [restschuld, setRestschuld] = useState("");
  const [stichtag, setStichtag] = useState("");
  const [kosten, setKosten] = useState<BankKostenwahl>({});
  const [einordnung, setEinordnung] = useState<Einordnung>(EINORDNUNG);
  const [zinskonto, setZinskonto] = useState("");
  const pruefung = useSubmitCheck(darlehenFehler({ name, restschuld, stichtag }));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pruefung.check()) return;
    const openingBalance = restschuld.trim() === "" ? 0 : (parseEuro(restschuld) ?? 0);
    void action.run(async () => {
      await create({
        data: {
          name: name.trim(),
          ...einordnung,
          openingBalance,
          openingDate: openingBalance > 0 ? stichtag : null,
          defaultKost1Id: kosten.kost1Id ?? null,
          defaultKost2Id: kosten.kost2Id ?? null,
          interestOwnAccountId: passendesZinskonto(data.ownAccounts, einordnung, zinskonto),
        },
      });
      setEinordnung(EINORDNUNG);
      setZinskonto("");
      setName("");
      setRestschuld("");
      setStichtag("");
      setKosten({});
      await router.invalidate();
    }, "Darlehen angelegt.");
  }

  return {
    ...{ name, setName, restschuld, setRestschuld, stichtag, setStichtag, kosten, setKosten },
    ...{ einordnung, setEinordnung, zinskonto, setZinskonto, pruefung, submit, action },
  };
}

function NeuesDarlehen({ data }: { data: Data }) {
  const { name, setName, restschuld, setRestschuld, stichtag, setStichtag, kosten, setKosten, ...rest } = useNeuesDarlehen(data);
  const { einordnung, setEinordnung, zinskonto, setZinskonto, pruefung, submit, action } = rest;
  return (
    <section className="card" aria-labelledby="neu-heading">
      <h2 id="neu-heading" style={{ margin: 0, fontSize: 16 }}>
        Darlehen anlegen
      </h2>
      <form ref={pruefung.form} noValidate className="stack" style={{ gap: 12 }} onSubmit={submit} aria-labelledby="neu-heading">
        <Field label="Name" error={pruefung.error("name")}>
          {(control) => (
            <input
              {...control}
              name="name"
              required
              maxLength={100}
              placeholder="z. B. Hausbank Investitionskredit"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <EinordnungFelder data={data} value={einordnung} onChange={setEinordnung} />
        <div className="form-row cols-2">
          <Field label="Restschuld bei Übernahme (€, leer bei einem neuen Darlehen)" error={pruefung.error("restschuld")}>
            {(control) => <input {...control} className="amount" inputMode="decimal" value={restschuld} onChange={(e) => setRestschuld(e.target.value)} />}
          </Field>
          <Field label="Stichtag der Restschuld" error={pruefung.error("stichtag")}>
            {(control) => <DatumFeld {...control} disabled={restschuld.trim() === ""} value={stichtag} onChange={setStichtag} />}
          </Field>
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          Geber und Restlaufzeit bestimmen das Konto (Verbindlichkeiten gegenüber Kreditinstituten bzw. Darlehen), Restlaufzeit und Verwendung das Zinskonto,
          die Verwendung auch die Zeile der Anlage EÜR. Ohne Angabe der Restlaufzeit bestätigt eine GmbH sie im Jahresabschluss. Nach der ersten Zuordnung sind
          diese Angaben fest.
          {aenderbar(data, einordnung)}
        </p>
        <BankKostenstellenWahl kostenstellen={data.kostenstellen} wert={kosten} onChange={setKosten} label=" (Vorgabe)" />
        <ZinskontoWahl accounts={data.ownAccounts} loan={einordnung} value={zinskonto} onChange={setZinskonto} />
        <div className="actions">
          <button type="submit" className="btn btn-primary" disabled={action.busy}>
            Darlehen anlegen
          </button>
        </div>
        <NoticeBanner notice={action.notice} />
      </form>
    </section>
  );
}

/** Was nach der ersten Zuordnung änderbar bleibt, soweit das Formular es zeigt */
function aenderbar({ kostenstellen, ownAccounts }: Data, einordnung: Einordnung): string {
  const felder = [
    ...(kostenstellen.some((k) => !k.archivedAt) ? ["Kostenstellen"] : []),
    ...(zinskontoWaehlbar(ownAccounts, { ...einordnung, interestOwnAccountId: null }) ? ["eigenes Zinskonto"] : []),
  ];
  return felder.length > 0 ? ` Später änderbar: ${felder.join(" und ")}.` : "";
}

type Einordnung = { lender: Darlehensgeber; term: DarlehenLaufzeit; purpose: DarlehenZweck };

const EINORDNUNG: Einordnung = { lender: "bank", term: "ohne", purpose: "betrieb" };

/** Geber, Restlaufzeit und Verwendung; sie bestimmen die Konten */
function EinordnungFelder({ data, value, onChange }: { data: Data; value: Einordnung; onChange: (wert: Einordnung) => void }) {
  return (
    <div className="form-row cols-3">
      <Field label="Darlehensgeber">
        {(control) => (
          <select {...control} value={value.lender} onChange={(e) => onChange({ ...value, lender: e.target.value as Darlehensgeber })}>
            {data.lenders.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Restlaufzeit">
        {(control) => (
          <select {...control} value={value.term} onChange={(e) => onChange({ ...value, term: e.target.value as DarlehenLaufzeit })}>
            {data.terms.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Verwendung">
        {(control) => (
          <select {...control} value={value.purpose} onChange={(e) => onChange({ ...value, purpose: e.target.value as DarlehenZweck })}>
            {data.purposes.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        )}
      </Field>
    </div>
  );
}
