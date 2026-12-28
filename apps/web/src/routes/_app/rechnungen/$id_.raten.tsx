import {
  addDays,
  addMonthsAnchored,
  anWerktagen,
  belegartWorte,
  formatEuro,
  hoechstensRaten,
  RATEN_ABSTAENDE,
  type RatenAbstand,
  ratenVorschlag,
} from "@haben/core";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, useRef, useState } from "react";
import { AddButton } from "../../../components/AddButton.tsx";
import { ComboField } from "../../../components/ComboField.tsx";
import { DatumFeld } from "../../../components/DatumFeld.tsx";
import { Field } from "../../../components/Field.tsx";
import { RemoveButton } from "../../../components/LineHeader.tsx";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { Select } from "../../../components/Select.tsx";
import { TotalsTable } from "../../../components/TotalsTable.tsx";
import { formatDate } from "../../../lib/format.ts";
import { tabTitel } from "../../../lib/tab-titel.ts";
import { useAction } from "../../../lib/use-action.ts";
import { useSubmitCheck } from "../../../lib/use-submit-check.ts";
import { getRatenzahlungVorschlag, ratenzahlungVereinbarenFn } from "../../../server/functions/ratenzahlung.ts";
import {
  formularFehler,
  letzterBetrag,
  ratenAus,
  type RatenZeile,
  summeDer,
  summeText,
  type Teilung,
  teilungFehler,
  teilungWerte,
  vorgabeAnzahl,
  zeilenAus,
} from "./-raten-formular.ts";

/** Ratenzahlung zu einer offenen Rechnung vereinbaren (#4065); die Rechnung selbst ändert sich dadurch nicht */
export const Route = createFileRoute("/_app/rechnungen/$id_/raten")({
  loader: ({ params }) => getRatenzahlungVorschlag({ data: params.id }),
  head: ({ loaderData }) => ({ meta: [{ title: tabTitel(`Ratenzahlung zu ${loaderData?.number ?? ""}`.trim()) }] }),
  component: RatenPage,
});

type Vorschlag = Awaited<ReturnType<typeof getRatenzahlungVorschlag>>;

/** Der nächste Monatserste, der übliche erste Termin */
const naechsterErster = (today: string) => addMonthsAnchored(today, 1, 1);

function RatenPage() {
  const vorschlag = Route.useLoaderData();
  const { id, number, documentType, problem } = vorschlag;
  const { wort } = belegartWorte(documentType);
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link to="/rechnungen">Rechnungen</Link> ›{" "}
            <Link to="/rechnungen/$id" params={{ id }}>
              {wort} {number}
            </Link>
          </div>
          <h1>Ratenzahlung vereinbaren</h1>
        </div>
      </div>
      {problem ? (
        <section className="card" aria-label="Ratenzahlung nicht möglich">
          <p style={{ margin: 0 }}>{problem}</p>
          <div className="actions">
            <Link className="btn" to="/rechnungen/$id" params={{ id }}>
              Zurück zur {wort}
            </Link>
          </div>
        </section>
      ) : (
        <RatenFormular vorschlag={vorschlag} />
      )}
    </>
  );
}

/** Aufteilung und die Raten daraus; jede Änderung oben rechnet die Zeilen neu, danach bleibt jede Zeile änderbar */
function useRaten({ open, today, bundesland }: Vorschlag) {
  const [teilung, setTeilung] = useState<Teilung>({ art: "anzahl", wert: vorgabeAnzahl(open) });
  const [ersterTermin, setErsterTermin] = useState(() => naechsterErster(today));
  const [abstand, setAbstand] = useState<RatenAbstand>("monat");
  const berechnet = (plan: { teilung: Teilung; ersterTermin: string; abstand: RatenAbstand }) =>
    plan.ersterTermin && !teilungFehler(plan.teilung, open)
      ? zeilenAus(anWerktagen(ratenVorschlag({ open, ersterTermin: plan.ersterTermin, abstand: plan.abstand, ...teilungWerte(plan.teilung) }), bundesland))
      : null;
  const [zeilen, setZeilen] = useState<RatenZeile[]>(() => berechnet({ teilung, ersterTermin, abstand }) ?? []);
  const [vonHand, setVonHand] = useState(false);
  const plan = { teilung, ersterTermin, abstand };
  return {
    ...plan,
    zeilen,
    /** Eine Zeile ist von Hand geändert: Das nächste `aendern` ersetzt sie */
    vonHand,
    zeilenVonHand(neu: RatenZeile[]) {
      setZeilen(neu);
      setVonHand(true);
    },
    /** Unfertiges („1“ auf dem Weg zu „12“) lässt die Zeilen stehen */
    aendern(neu: Partial<typeof plan>) {
      const naechster = { ...plan, ...neu };
      setTeilung(naechster.teilung);
      setErsterTermin(naechster.ersterTermin);
      setAbstand(naechster.abstand);
      const neueZeilen = berechnet(naechster);
      if (!neueZeilen) return;
      setZeilen(neueZeilen);
      setVonHand(false);
    },
  };
}

type Raten = ReturnType<typeof useRaten>;
type Fehler = (key: string) => string | undefined;

function RatenFormular({ vorschlag }: { vorschlag: Vorschlag }) {
  const { id, open, customer, dueDate, today } = vorschlag;
  const navigate = useNavigate();
  const save = useServerFn(ratenzahlungVereinbarenFn);
  const { busy, notice, run } = useAction();
  const raten = useRaten(vorschlag);
  const summe = summeText(raten.zeilen, open);
  const { form, error, check } = useSubmitCheck<string>(formularFehler({ ...raten, open, today }));

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!check()) return;
    void run(async () => {
      await save({ data: { invoiceId: id, installments: ratenAus(raten.zeilen) } });
      await navigate({ to: "/rechnungen/$id", params: { id } });
    });
  }

  return (
    <form ref={form} className="stack" aria-label="Ratenzahlung" onSubmit={onSubmit} noValidate>
      <NoticeBanner notice={notice} />
      <section className="card stack" aria-labelledby="aufteilung">
        <h2 id="aufteilung">Aufteilung</h2>
        <p className="small muted" style={{ margin: 0 }}>
          {customer} schuldet noch <span className="amount">{formatEuro(open)}</span>, fällig laut Rechnung am {formatDate(dueDate)}. Die Rechnung, ihre Buchung
          und die Umsatzsteuer bleiben, wie sie sind.
        </p>
        <AufteilungFelder raten={raten} fehler={error} open={open} today={today} />
        {/* Leer bereit, damit der Screenreader ihn nach der ersten Änderung an einer Rate ansagt */}
        <div className="small muted" aria-live="polite">
          {raten.vonHand && "Änderst du hier noch etwas, rechnet Haben alle Raten neu. Deine Änderungen an einzelnen Raten gehen dabei verloren."}
        </div>
      </section>
      <section className="card stack" aria-labelledby="raten">
        <h2 id="raten">Raten</h2>
        <p className="small muted" style={{ margin: 0 }}>
          Fällt ein Termin auf ein Wochenende oder einen Feiertag, gilt der nächste Werktag.
        </p>
        <RatenZeilen raten={raten} fehler={error} hoechstens={hoechstensRaten(open)} today={today} />
        <TotalsTable
          caption="Summe der Raten"
          rows={[{ label: "Offener Betrag", amount: formatEuro(open) }]}
          total={{ label: "Summe der Raten", amount: formatEuro(summeDer(raten.zeilen)) }}
        />
        {/* Ohne aria-live: Er wechselt mit jeder Ziffer; beim Speichern steht er als Fehler an der letzten Rate (DESIGN.md, Felder) */}
        <div className="small muted raten-summe">{error(letzterBetrag(raten.zeilen)) ? null : summe}</div>
        <div className="actions">
          <Link className="btn" to="/rechnungen/$id" params={{ id }}>
            Abbrechen
          </Link>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Speichert …" : "Ratenzahlung vereinbaren"}
          </button>
        </div>
      </section>
    </form>
  );
}

function AufteilungFelder({ raten, fehler, open, today }: { raten: Raten; fehler: Fehler; open: number; today: string }) {
  const { teilung, ersterTermin, abstand, aendern } = raten;
  const inRaten = teilung.art === "anzahl";
  return (
    <div className="form-grid">
      <Field label="Aufteilen in" error={fehler("teilung") ?? (teilung.wert.trim() ? (teilungFehler(teilung, open) ?? undefined) : undefined)}>
        {(control) => (
          <ComboField name="Aufteilen in">
            <input
              {...control}
              className="amount"
              inputMode={inRaten ? "numeric" : "decimal"}
              aria-label={`Aufteilen in: ${inRaten ? "Anzahl der Raten" : "Betrag je Rate in Euro"}`}
              value={teilung.wert}
              onChange={(e) => aendern({ teilung: { ...teilung, wert: e.target.value } })}
            />
            <Select
              label="Aufteilen nach Anzahl oder Betrag"
              value={teilung.art}
              options={[
                { value: "anzahl", label: "Raten" },
                { value: "betrag", label: "€ je Rate" },
              ]}
              onChange={(art) => aendern({ teilung: { art: art as Teilung["art"], wert: art === "anzahl" ? vorgabeAnzahl(open) : "" } })}
            />
          </ComboField>
        )}
      </Field>
      <Field label="Erster Termin" error={fehler("ersterTermin")}>
        {(control) => <DatumFeld {...control} required min={today} value={ersterTermin} onChange={(wert) => aendern({ ersterTermin: wert })} />}
      </Field>
      <Field label="Abstand">
        {(control) => (
          <Select
            {...control}
            value={abstand}
            options={Object.entries(RATEN_ABSTAENDE).map(([value, label]) => ({ value, label }))}
            onChange={(wert) => aendern({ abstand: wert as RatenAbstand })}
          />
        )}
      </Field>
    </div>
  );
}

function RatenZeilen({ raten: { zeilen, zeilenVonHand }, fehler, hoechstens, today }: { raten: Raten; fehler: Fehler; hoechstens: number; today: string }) {
  const liste = useRef<HTMLDivElement>(null);
  const update = (key: string, neu: Partial<RatenZeile>) => zeilenVonHand(zeilen.map((z) => (z.key === key ? { ...z, ...neu } : z)));
  /** Frühester Tag einer Rate: nach der davor, die erste ab heute */
  const ab = (i: number) => (zeilen[i - 1]?.dueDate ? addDays(zeilen[i - 1]!.dueDate, 1) : today);
  /** Nach dem Entfernen: der Mülleimer der Rate, die nachrückt, sonst der letzten; bei zwei Raten gibt es keinen, dann ihr Termin */
  const fokusAn = (i: number) => {
    const reihen = [...(liste.current?.querySelectorAll<HTMLElement>(".raten-zeile") ?? [])];
    const reihe = reihen[Math.min(i, reihen.length - 1)];
    return reihe?.querySelector<HTMLElement>(".btn-danger") ?? reihe?.querySelector<HTMLElement>("input");
  };
  return (
    <div className="stack" ref={liste}>
      {zeilen.map((zeile, i) => (
        <fieldset key={zeile.key} className="raten-zeile">
          <legend className="visually-hidden">Rate {i + 1}</legend>
          <span className="raten-nr" aria-hidden="true">
            {i + 1}
          </span>
          <Field label="Fällig am" error={fehler(`termin-${zeile.key}`)}>
            {(control) => <DatumFeld {...control} required min={ab(i)} value={zeile.dueDate} onChange={(dueDate) => update(zeile.key, { dueDate })} />}
          </Field>
          <Field label="Betrag (€)" error={fehler(`betrag-${zeile.key}`)}>
            {(control) => (
              <input
                {...control}
                className="amount"
                inputMode="decimal"
                required
                value={zeile.betrag}
                onChange={(e) => update(zeile.key, { betrag: e.target.value })}
              />
            )}
          </Field>
          {zeilen.length > 2 && (
            <RemoveButton
              name={`Rate ${i + 1} entfernen`}
              tip="Rate entfernen"
              onClick={() => zeilenVonHand(zeilen.filter((z) => z.key !== zeile.key))}
              danach={() => fokusAn(i)}
            />
          )}
        </fieldset>
      ))}
      {zeilen.length < hoechstens ? (
        <AddButton flush onClick={() => zeilenVonHand([...zeilen, ...zeilenAus([{ dueDate: "", amount: 0 }])])}>
          Rate hinzufügen
        </AddButton>
      ) : (
        <p className="small muted" style={{ margin: 0 }}>
          Höchstens {hoechstens} Raten.
        </p>
      )}
    </div>
  );
}
