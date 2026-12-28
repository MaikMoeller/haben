import { TRIP_KIND_LABEL, TRIP_KINDS, type TripKind } from "@haben/core";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, useId, useState } from "react";
import { Combobox } from "../../components/Combobox.tsx";
import { DatumFeld } from "../../components/DatumFeld.tsx";
import { Field, type FieldControlProps } from "../../components/Field.tsx";
import { FormDialog } from "../../components/FormDialog.tsx";
import { NoticeBanner } from "../../components/NoticeBanner.tsx";
import { Select } from "../../components/Select.tsx";
import { searchOptions } from "../../lib/combobox.ts";
import { MAX_TEXT } from "../../lib/fahrtenbuch.ts";
import { ERSTES_DATUM } from "../../lib/jahre.ts";
import { useAction } from "../../lib/use-action.ts";
import { useSubmitCheck } from "../../lib/use-submit-check.ts";
import { createTripFn } from "../../server/functions/fahrtenbuch.ts";
import { endeDerFahrt, type FahrtEingabe, fahrtFehler, fahrtInput, folgenDerEingabe } from "./-fahrtenbuch-eingabe.ts";
import type { Data, Fahrzeug } from "./-fahrtenbuch-fahrzeug.tsx";

const ARTEN = TRIP_KINDS.map((value) => ({ value, label: value === "stand" ? "Nur Kilometerstand" : TRIP_KIND_LABEL[value] }));

const artHinweis = (wegBetrieblich: boolean): Record<TripKind, string> => ({
  betrieblich: "Zu Kunden, Terminen oder Besorgungen für den Betrieb. Pflicht sind Ziel und Zweck, dazu der Geschäftspartner, wenn du jemanden besucht hast.",
  betriebsstaette: wegBetrieblich
    ? "Zwischen Wohnung und Betriebsstätte, auch Familienheimfahrten bei doppelter Haushaltsführung. Zählt zu den betrieblichen Kilometern."
    : "Zwischen Wohnung und Betriebsstätte. Zählt nicht zu den betrieblichen Kilometern, beim Dienstwagen gehört der Weg zum Arbeitslohn.",
  privat: "Hier genügen die Kilometer. Mehrere private Fahrten hintereinander kannst du zusammen eintragen.",
  stand: "Der abgelesene Stand ohne Fahrt, etwa zu Beginn des Fahrtenbuchs und am 31. Dezember. Er trennt die Zeiträume.",
});

type Aendern = (neu: Partial<FahrtEingabe>) => void;
type Fehler = (feld: keyof ReturnType<typeof fahrtFehler>) => string | undefined;

function KmFeld({ value, onChange, ...control }: FieldControlProps & { value: string; onChange: (text: string) => void }) {
  return <input {...control} required inputMode="numeric" className="num" autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} />;
}

/** Tag und Kilometerstand zu Beginn und am Ende, beim Kilometerstand ohne Fahrt nur einmal */
function StreckeFelder({ eingabe, aendern, error, heute }: { eingabe: FahrtEingabe; aendern: Aendern; error: Fehler; heute: string }) {
  const { kind, startDate, startKm, endKm } = eingabe;
  const fahrt = kind !== "stand";
  return (
    <>
      <div className="form-row cols-2">
        <Field label={fahrt ? "Datum zu Beginn" : "Datum"} error={error("startDate")}>
          {(control) => <DatumFeld {...control} required min={ERSTES_DATUM} max={heute} value={startDate} onChange={(wert) => aendern({ startDate: wert })} />}
        </Field>
        <Field label={fahrt ? "Kilometerstand zu Beginn" : "Kilometerstand"} error={error("startKm")}>
          {(control) => <KmFeld {...control} value={startKm} onChange={(text) => aendern({ startKm: text })} />}
        </Field>
      </div>
      {fahrt && (
        <div className="form-row cols-2">
          <Field label="Datum am Ende" error={error("endDate")}>
            {(control) => (
              <DatumFeld
                {...control}
                required
                min={startDate || ERSTES_DATUM}
                max={heute}
                value={endeDerFahrt(eingabe)}
                onChange={(wert) => aendern({ endDate: wert })}
              />
            )}
          </Field>
          <Field label="Kilometerstand am Ende" error={error("endKm")}>
            {(control) => <KmFeld {...control} value={endKm} onChange={(text) => aendern({ endKm: text })} />}
          </Field>
        </div>
      )}
    </>
  );
}

/** Freier Text mit den Kontakten als Vorschlag; die Auswahl übernimmt nur den Namen */
function PartnerFeld({ eingabe, aendern, error, contacts }: { eingabe: FahrtEingabe; aendern: Aendern; error: Fehler; contacts: Data["contacts"] }) {
  return (
    <Field label="Geschäftspartner (falls besucht)" error={error("partner")}>
      {(control) => (
        <Combobox
          {...control}
          freeText
          value={eingabe.partner}
          onInput={(partner) => aendern({ partner })}
          search={() => searchOptions(contacts, eingabe.partner, (c) => [c.name, c.ort])}
          describe={(c) => ({ key: c.id, label: c.name, meta: c.ort, selected: c.name === eingabe.partner })}
          onPick={(c) => aendern({ partner: c.name })}
          noHits={null}
        />
      )}
    </Field>
  );
}

function BetrieblichFelder({ eingabe, aendern, error, contacts }: { eingabe: FahrtEingabe; aendern: Aendern; error: Fehler; contacts: Data["contacts"] }) {
  const { destination, purpose, detour } = eingabe;
  return (
    <>
      <div className="form-row cols-2">
        <Field label="Ziel" error={error("destination")}>
          {(control) => (
            <input
              {...control}
              required
              maxLength={MAX_TEXT}
              placeholder="Hauptstraße 1, Musterstadt"
              value={destination}
              onChange={(e) => aendern({ destination: e.target.value })}
            />
          )}
        </Field>
        <Field label="Zweck" error={error("purpose")}>
          {(control) => (
            <input
              {...control}
              required
              maxLength={MAX_TEXT}
              placeholder="Workshop zur Einführung"
              value={purpose}
              onChange={(e) => aendern({ purpose: e.target.value })}
            />
          )}
        </Field>
      </div>
      <div className="form-row cols-2">
        <PartnerFeld eingabe={eingabe} aendern={aendern} error={error} contacts={contacts} />
        <Field label="Umweg (falls gefahren)">
          {(control) => (
            <input
              {...control}
              maxLength={MAX_TEXT}
              placeholder="über Beispielheim wegen Sperrung"
              value={detour}
              onChange={(e) => aendern({ detour: e.target.value })}
            />
          )}
        </Field>
      </div>
    </>
  );
}

/** Fahrt oder Kilometerstand eintragen, vorbelegt mit `start` */
export function FahrtDialog({
  start,
  fahrzeug,
  contacts,
  heute,
  wegBetrieblich,
  onClose,
  onDone,
}: {
  start: FahrtEingabe;
  fahrzeug: Fahrzeug;
  contacts: Data["contacts"];
  heute: string;
  /** Ob Wege zur Betriebsstätte betrieblich zählen, je nach Rechtsform */
  wegBetrieblich: boolean;
  onClose: () => void;
  onDone: (eingabe: FahrtEingabe) => Promise<void>;
}) {
  const create = useServerFn(createTripFn);
  const { busy, notice, run } = useAction();
  const [eingabe, setEingabe] = useState(start);
  const aendern: Aendern = (neu) => setEingabe((alt) => ({ ...alt, ...neu }));
  const { form, error, check } = useSubmitCheck(fahrtFehler(eingabe, heute));
  const { kind } = eingabe;
  const folgen = folgenDerEingabe(fahrzeug.last, eingabe, heute);
  const folgenId = useId();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!check()) return;
    void run(async () => {
      await create({ data: fahrtInput(fahrzeug.id, eingabe) });
      await onDone(eingabe);
    });
  }

  const titel = `Fahrt mit ${fahrzeug.name} eintragen`;
  return (
    <FormDialog open title={titel} onClose={onClose} gesperrt={busy}>
      <form ref={form} noValidate onSubmit={onSubmit} aria-label={titel}>
        <Field label="Art" hint={artHinweis(wegBetrieblich)[kind]}>
          {(control) => <Select {...control} value={kind} options={ARTEN} onChange={(art) => aendern({ kind: art as TripKind })} />}
        </Field>
        <StreckeFelder eingabe={eingabe} aendern={aendern} error={error} heute={heute} />
        {kind === "betrieblich" && <BetrieblichFelder eingabe={eingabe} aendern={aendern} error={error} contacts={contacts} />}
        {kind === "betriebsstaette" && (
          <Field label="Betriebsstätte (optional)">
            {(control) => <input {...control} maxLength={MAX_TEXT} value={eingabe.destination} onChange={(e) => aendern({ destination: e.target.value })} />}
          </Field>
        )}
        {folgen.length > 0 && (
          <div id={folgenId} className="banner banner-info" style={{ flexDirection: "column", gap: 8 }}>
            {folgen.map((text) => (
              <p key={text} style={{ margin: 0 }}>
                {text}
              </p>
            ))}
          </div>
        )}
        <p className="small muted" style={{ margin: 0 }}>
          Mit dem Eintragen steht der Eintrag fest. Einen Fehler stornierst du und trägst ihn neu ein; beide bleiben sichtbar.
        </p>
        <NoticeBanner notice={notice} />
        <div className="actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Abbrechen
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy} aria-describedby={folgen.length > 0 ? folgenId : undefined}>
            Eintragen
          </button>
        </div>
      </form>
    </FormDialog>
  );
}
