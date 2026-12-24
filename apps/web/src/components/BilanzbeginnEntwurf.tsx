import { formatDecimal, formatEuro, parseEuro, uebergangsgewinn } from "@haben/core";
import { Link, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Fragment, useState, type FormEvent } from "react";
import { useFokusNachSperre } from "../lib/use-fokus-nach-sperre.ts";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import { bilanzbeginnFehler } from "../lib/bilanzbeginn-fehler.ts";
import { useAction } from "../lib/use-action.ts";
import { type getBilanzEntwurf, setBilanzbeginn } from "../server/functions/gewinnermittlung.ts";
import { BilanzBestaende, BilanzKorrekturen, type BilanzSaldo, type BilanzKorrektur } from "./BilanzbeginnZeilen.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { VerlassenNachfragen } from "./VerlassenNachfragen.tsx";
import { Icon } from "./Icon.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { Accordion } from "./Accordion.tsx";
import { EinklappAbschnitt } from "./firma/EinklappAbschnitt.tsx";

type Entwurf = Awaited<ReturnType<typeof getBilanzEntwurf>>;
function betrag(text: string): number {
  const wert = parseEuro(text);
  if (wert === null || Math.abs(wert) > 100_000_000_00) throw new Error("Bitte jeden Betrag in Euro mit höchstens zwei Nachkommastellen eintragen.");
  return wert;
}

export function BilanzbeginnEntwurf({ entwurf, onReset }: { entwurf: Entwurf; onReset: () => void }) {
  const router = useRouter();
  const save = useServerFn(setBilanzbeginn);
  const action = useAction();
  useFokusNachSperre(action.busy);
  const [balances, setBalances] = useState<BilanzSaldo[]>(entwurf.balances.map((r) => ({ ...r, saldo: formatDecimal(r.saldo) })));
  const [corrections, setCorrections] = useState<BilanzKorrektur[]>(entwurf.corrections.map((r) => ({ ...r, betrag: formatDecimal(r.betrag) })));
  const [initial] = useState(() => JSON.stringify({ balances, corrections }));
  const [gespeichert, setGespeichert] = useState(false);
  const [verwerfen, setVerwerfen] = useState(false);
  const [unterlagenOffen, setUnterlagenOffen] = useState(false);
  const geaendert = !gespeichert && JSON.stringify({ balances, corrections }) !== initial;
  const check = useSubmitCheck(bilanzbeginnFehler(balances, corrections));
  const [checked, setChecked] = useState<ReturnType<typeof eingabe> | null>(null);
  function eingabe() {
    return {
      year: entwurf.year,
      kind: entwurf.kind,
      stand: entwurf.stand,
      bestaetigt: true as const,
      balances: balances.map((r) => ({ account: r.account, saldo: betrag(r.saldo) })),
      corrections: corrections.map((r) => ({ ...r, betrag: betrag(r.betrag) })),
    };
  }
  function pruefen(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!check.check()) return;
    void action.run(async () => {
      setChecked(eingabe());
    });
  }
  async function festschreiben() {
    if (!checked) return;
    if (await action.run(() => save({ data: checked }))) {
      setGespeichert(true);
      await router.invalidate();
    }
  }
  return (
    <>
      <VerlassenNachfragen geaendert={geaendert} />
      <form noValidate ref={check.form} className="stack" aria-label="Eröffnungsbilanz prüfen" onSubmit={pruefen}>
        <fieldset className="fieldset-plain stack" disabled={action.busy}>
          <div className="card stack">
            <h2>Entwurf zum 1. Januar {entwurf.year}</h2>
            <p>
              Die Eingaben werden erst mit der ausdrücklichen Festschreibung gespeichert. Ändert sich der Buchungsstand, muss der Entwurf neu erzeugt werden.
            </p>
            <ul>
              {entwurf.hinweise.map((h) => (
                <li key={h}>{h}</li>
              ))}
              {entwurf.frueher && (
                <li>
                  Bestände aus {entwurf.frueher.kontenrahmen} sind nicht übernommen. Trage sie auf dem passenden Konto in {entwurf.company.kontenrahmen} ein
                  oder zähle sie zum vorhandenen Bestand dazu, und passe die Übergangskorrekturen an. Bei Bankkonten zählt nur der Kontoauszug.
                  <dl className="facts" style={{ gridTemplateColumns: "minmax(0, 1fr) auto", maxWidth: 520, marginTop: 4 }}>
                    {entwurf.frueher.balances.map((r) => (
                      <Fragment key={r.account}>
                        <dt>
                          {r.account} {r.name}
                        </dt>
                        <dd className="amount">{formatEuro(r.saldo)}</dd>
                      </Fragment>
                    ))}
                  </dl>
                </li>
              )}
            </ul>
            <p>Kontenrahmen: {entwurf.company.kontenrahmen}</p>
            {entwurf.vorjahr && (
              <p>
                EÜR {entwurf.vorjahr.year}: {entwurf.vorjahr.abgeschlossen ? "abgeschlossen" : "noch offen"}.{" "}
                <Link to="/jahreserklaerung/$jahr" params={{ jahr: String(entwurf.vorjahr.year) }}>
                  Vorjahr ansehen
                </Link>
              </p>
            )}
            <Accordion inKarte>
              <EinklappAbschnitt id="bilanzbeginn-unterlagen" titel="Welche Unterlagen brauche ich?" offen={unterlagenOffen} onOffen={setUnterlagenOffen}>
                <p>
                  Kontoauszüge und offene Rechnungen für Bank, Forderungen und Schulden; eine Inventurliste für vorhandene Waren. Rückstellungen sind erwartete
                  Verpflichtungen, Abgrenzungen ordnen vorausbezahlte Leistungen dem passenden Jahr zu. Prüfe jede steuerliche Korrektur anhand ihrer bisherigen
                  EÜR-Behandlung.
                </p>
              </EinklappAbschnitt>
            </Accordion>
            <div>
              <button type="button" className="btn" onClick={() => (geaendert ? setVerwerfen(true) : onReset())}>
                Entwurf neu erzeugen
              </button>
            </div>
          </div>
          <BilanzBestaende rows={balances} onChange={setBalances} error={check.error} names={entwurf.names} />
          {entwurf.kind === "wechsel" && <BilanzKorrekturen rows={corrections} onChange={setCorrections} error={check.error} />}
          {entwurf.kind === "wechsel" && (
            <p className="muted">
              Haben weist den Übergangsgewinn vollständig im Wechseljahr aus. Eine Verteilung auf zwei oder drei Jahre beantragst du selbst in Mein ELSTER;
              Haben verteilt nichts.
            </p>
          )}
          <NoticeBanner notice={action.notice} />
          {entwurf.hindernisse.length > 0 && (
            <div className="banner banner-warn" role="status">
              <Icon name="alert" />
              <div>
                <strong>Vor dem Festschreiben klären</strong>
                <ul>
                  {entwurf.hindernisse.map((h) => (
                    <li key={h}>{h}</li>
                  ))}
                </ul>
                {entwurf.vorjahr && !entwurf.vorjahr.abgeschlossen && (
                  <Link to="/jahreserklaerung/$jahr" params={{ jahr: String(entwurf.vorjahr.year) }}>
                    EÜR {entwurf.vorjahr.year} ansehen
                  </Link>
                )}
              </div>
            </div>
          )}

          <div>
            <button type="submit" className="btn btn-primary" disabled={action.busy || entwurf.hindernisse.length > 0}>
              Eröffnung prüfen und festschreiben
            </button>
          </div>
        </fieldset>
      </form>
      <ConfirmDialog
        open={verwerfen}
        title="Eingaben im Entwurf verwerfen?"
        confirmLabel="Eingaben verwerfen"
        danger
        onConfirm={onReset}
        onClose={() => setVerwerfen(false)}
      >
        <p>Deine Änderungen an Beständen und Begründungen gehen verloren. Danach kannst du den Entwurf aus dem aktuellen Buchungsstand neu erzeugen.</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={checked !== null}
        title={`Bilanzbeginn ${entwurf.year} festschreiben?`}
        confirmLabel="Bilanzbeginn festschreiben"
        danger
        onConfirm={() => void festschreiben()}
        onClose={() => setChecked(null)}
        acknowledge="Ich habe alle Bestände und steuerlichen Übergangskorrekturen geprüft."
        facts={
          checked
            ? [
                { label: "Beginn", value: `1. Januar ${entwurf.year}` },
                ...(entwurf.vorjahr ? [{ label: `EÜR ${entwurf.vorjahr.year}`, value: entwurf.vorjahr.abgeschlossen ? "abgeschlossen" : "noch offen" }] : []),
                { label: "Inhaberkapital", value: formatEuro(checked.balances.reduce((s, r) => s + r.saldo, 0)) },
                ...(entwurf.kind === "wechsel"
                  ? [{ label: "Übergangsgewinn im Wechseljahr", value: formatEuro(uebergangsgewinn(checked.corrections)), strong: true }]
                  : []),
              ]
            : []
        }
      >
        <p>
          Haben speichert die Eröffnung und den Beginn der Bilanzierung unveränderlich. Ein isoliertes Storno oder ein Rückwechsel zur EÜR ist nicht möglich.
        </p>
        {entwurf.kind === "wechsel" && <p>Das abgeschlossene EÜR-Vorjahr bleibt gesperrt. Frühere Jahre bleiben EÜR.</p>}
      </ConfirmDialog>
    </>
  );
}
