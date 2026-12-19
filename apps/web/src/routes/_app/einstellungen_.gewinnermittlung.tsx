import { tabTitel } from "../../lib/tab-titel.ts";
import { currentYear, formatEuro, isEinzelunternehmen, uebergangsgewinn } from "@haben/core";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import { BilanzbeginnEntwurf } from "../../components/BilanzbeginnEntwurf.tsx";
import { useFokusNachSperre } from "../../lib/use-fokus-nach-sperre.ts";
import { Optionsfelder } from "../../components/Optionsfelder.tsx";
import { useSubmitCheck } from "../../lib/use-submit-check.ts";
import { Field } from "../../components/Field.tsx";
import { NoticeBanner } from "../../components/NoticeBanner.tsx";
import { useAction } from "../../lib/use-action.ts";
import { getBilanzbeginn, getBilanzEntwurf } from "../../server/functions/gewinnermittlung.ts";

export const Route = createFileRoute("/_app/einstellungen_/gewinnermittlung")({
  loader: () => getBilanzbeginn(),
  head: () => ({ meta: [{ title: tabTitel("Gewinnermittlung") }] }),
  component: Bilanzbeginn,
});
function Bilanzbeginn() {
  const { company, beginn, names } = Route.useLoaderData();
  const [year, setYear] = useState(currentYear());
  const check = useSubmitCheck({ year: Number.isInteger(year) && year >= 2000 && year <= 2100 ? null : "Wähle ein Jahr von 2000 bis 2100." });
  const [kind, setKind] = useState<"wechsel" | "direkt">("wechsel");
  const [entwurf, setEntwurf] = useState<Awaited<ReturnType<typeof getBilanzEntwurf>> | null>(null);
  const laden = useServerFn(getBilanzEntwurf);
  const action = useAction();
  useFokusNachSperre(action.busy);
  function erzeugen(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!check.check()) return;
    void action.run(async () => {
      setEntwurf(await laden({ data: { year, kind } }));
    });
  }
  return (
    <>
      <div className="page-head">
        <div>
          <Link to="/einstellungen" search={{ bereich: "firma" }}>
            ‹ Firmendaten
          </Link>
          <h1>Gewinnermittlung</h1>
        </div>
      </div>
      {!isEinzelunternehmen(company.rechtsform) ? (
        <p>Dieser Bilanzbeginn ist für Einzelunternehmen und e.K. vorgesehen.</p>
      ) : beginn ? (
        <section className="card stack">
          <h2>Bilanzbeginn am 1. Januar {beginn.year}</h2>
          <p>
            {beginn.kind === "wechsel"
              ? "Wechsel von der EÜR; frühere Jahre bleiben EÜR."
              : "Direkter Bilanzstart mit übernommenen Anfangssalden; kein EÜR-Übergang."}{" "}
            Der Einstieg ist festgeschrieben.
          </p>
          <p>Kontenrahmen: {company.kontenrahmen}</p>
          <h3>Eröffnungsbestände</h3>
          <ul>
            {beginn.balances.map((r) => (
              <li key={r.account}>
                Konto {r.account} – {names[r.account] ?? "Sachkonto"}: <span className="amount">{formatEuro(r.saldo)}</span>
              </li>
            ))}
          </ul>
          {beginn.kind === "wechsel" && (
            <>
              <h3>
                Übergangsgewinn {beginn.year}: {formatEuro(uebergangsgewinn(beginn.corrections))}
              </h3>
              <ul>
                {beginn.corrections.map((r, i) => (
                  <li key={i}>
                    {r.bezeichnung}: {formatEuro(r.betrag)}. {r.begruendung}
                  </li>
                ))}
              </ul>
              <p>Vollständig im Wechseljahr ausgewiesen. Eine Verteilung beantragst du selbst in Mein ELSTER.</p>
            </>
          )}
          <div>
            <Link className="btn btn-primary" to="/abschluss/$jahr" params={{ jahr: String(beginn.year) }}>
              Geschäftsjahr {beginn.year} ansehen
            </Link>
          </div>
        </section>
      ) : entwurf ? (
        <BilanzbeginnEntwurf entwurf={entwurf} onReset={() => setEntwurf(null)} />
      ) : (
        <form noValidate ref={check.form} className="card stack" aria-label="Bilanzbeginn vorbereiten" onSubmit={erzeugen}>
          <h2>Eröffnungsbilanz vorbereiten</h2>
          <p>
            Die Rechtsform bleibt erhalten. Privatkonten bleiben verfügbar. Der Einstieg gilt ab dem 1. Januar und wird erst nach Prüfung der Bestände
            festgeschrieben.
          </p>
          <fieldset className="fieldset-plain" disabled={action.busy}>
            <div className="form-row cols-2">
              <Field label="Erstes Bilanzjahr in Haben" error={check.error("year")}>
                {(control) => (
                  <input {...control} required type="number" min={2000} max={2100} value={year} onChange={(e) => setYear(Number(e.target.value))} />
                )}
              </Field>
              <Optionsfelder
                label="Bisherige Gewinnermittlung"
                options={[
                  { value: "wechsel", label: "Bisher EÜR – zur Bilanz wechseln" },
                  { value: "direkt", label: "Ich bilanziere bereits / starte direkt mit Bilanz" },
                ]}
                value={kind}
                onChange={setKind}
              />
            </div>
          </fieldset>
          <p>
            {kind === "wechsel"
              ? "Vor dem Festschreiben muss das letzte EÜR-Jahr abgeschlossen sein: EÜR-Abgabe vermerkt oder Jahr gesperrt. Die Übergangsrechnung verhindert eine doppelte oder fehlende Gewinnberücksichtigung."
              : "Übernimm geprüfte Anfangssalden deiner bisherigen Bilanz. Es entsteht kein EÜR-Übergangsgewinn. Frühere EÜR-Buchungen in Haben dürfen nicht umgedeutet werden."}
          </p>
          <NoticeBanner notice={action.notice} />
          <div>
            <button type="submit" className="btn btn-primary" disabled={action.busy}>
              Eröffnungsentwurf erzeugen
            </button>
          </div>
        </form>
      )}
    </>
  );
}
