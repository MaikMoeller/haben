import { parsePersonenkonto, PERSONENKONTO_BEREICH, personenkontenBetroffen, sammelkreditorBetroffen } from "@haben/core";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { errorMessage, fehlerFelder } from "../lib/format.ts";
import { useAction } from "../lib/use-action.ts";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import { saveDatevNumbersFn } from "../server/functions/datev-export.ts";
import type { datevNumbers } from "../server/modules/auswertungen/index.ts";
import { Field } from "./Field.tsx";
import { DatevDownload } from "./DatevDownload.tsx";
import { sammelkreditorZumSpeichern } from "./DatevSammelkreditor.ts";

/** DATEV-Buchungsstapel für die Steuerberatung (Einstellungen); Jahre und Nummern kommen aus dem Loader */
export function DatevCard({ years, numbers }: { years: number[]; numbers: Awaited<ReturnType<typeof datevNumbers>> }) {
  const save = useServerFn(saveDatevNumbersFn);
  const [beraterNr, setBeraterNr] = useState(numbers.beraterNr);
  const [mandantNr, setMandantNr] = useState(numbers.mandantNr);
  const [ab, setAb] = useState<number | null>(numbers.personenkontenAb);
  const [savedAb, setSavedAb] = useState<number | null>(numbers.personenkontenAb);
  const [sammelkreditor, setSammelkreditor] = useState(numbers.sammelkreditor === null ? "" : String(numbers.sammelkreditor));
  const [savedSammelkreditor, setSavedSammelkreditor] = useState<number | null>(numbers.sammelkreditor);
  const [ausNummer, setAusNummer] = useState(numbers.personenkontoAusNummer);
  const [bestaetigt, setBestaetigt] = useState(false);
  const [saved, setSaved] = useState(Boolean(numbers.beraterNr && numbers.mandantNr));
  const { busy, notice, setNotice, run } = useAction();
  const vergeben = useSammelkreditorFehler(busy);
  const kontenrahmen = numbers.kontenrahmen;
  const thisYear = numbers.aktuellesJahr;
  // Ab-Jahre: vom ersten gebuchten Jahr bis zum nächsten; ein gespeichertes älteres bleibt wählbar
  const firstYear = Math.min(numbers.gebuchteJahre[0] ?? thisYear, savedAb ?? thisYear, thisYear);
  const abYears = Array.from({ length: thisYear + 2 - firstYear }, (_, i) => firstYear + i);
  const kreditor = parsePersonenkonto("kreditor", sammelkreditor);
  const neuerSammelkreditor = sammelkreditorZumSpeichern(ab, sammelkreditor, savedSammelkreditor);
  const sammelkreditorDanach = neuerSammelkreditor === undefined ? savedSammelkreditor : neuerSammelkreditor;
  // Wie auf dem Server: Der Sammelkreditor zählt nach dem gespeicherten Schalter, mit dem ein abgegebener Stapel entstand
  const betroffen = [
    ...new Set([
      ...personenkontenBetroffen(savedAb, ab, numbers.gebuchteJahre, thisYear),
      ...sammelkreditorBetroffen(savedSammelkreditor, sammelkreditorDanach, savedAb, numbers.gebuchteJahre, thisYear, numbers.stornoJahre),
    ]),
  ].sort((a, b) => a - b);
  const pruefung = useSubmitCheck(
    // Ohne Personenkonten steht das Feld nicht da und geht nicht mit (sammelkreditorZumSpeichern); es bleibt der bisherige
    { sammelkreditor: ab === null || kreditor.ok ? null : kreditor.error, bestaetigt: betroffen.length > 0 && !bestaetigt ? "Bestätigung fehlt." : null },
    { feldregeln: true },
  );

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!pruefung.check()) return;
    void run(async () => {
      const data = { beraterNr, mandantNr, personenkontenAb: ab, sammelkreditor: neuerSammelkreditor, personenkontoAusNummer: ausNummer, bestaetigt };
      if (!(await vergeben.versuche(() => save({ data })))) return;
      setSaved(true);
      setSavedAb(ab);
      setSavedSammelkreditor(sammelkreditorDanach);
      setBestaetigt(false);
      setNotice({ tone: "ok", text: "Gespeichert." });
    });
  }

  return (
    <form ref={pruefung.form} noValidate className="card" onSubmit={onSubmit} aria-labelledby="datev-heading">
      <h2 id="datev-heading">DATEV-Export</h2>
      <p className="small muted" style={{ margin: 0 }}>
        Alle Buchungen eines Jahres oder Zeitraums als DATEV-Buchungsstapel ({kontenrahmen || "SKR03/SKR04"}) für die Steuerberatung.
      </p>
      <DatevNummern
        beraterNr={beraterNr}
        mandantNr={mandantNr}
        onChange={(patch) => {
          if (patch.beraterNr !== undefined) setBeraterNr(patch.beraterNr);
          if (patch.mandantNr !== undefined) setMandantNr(patch.mandantNr);
          setSaved(false);
        }}
      />
      <p className="small muted" style={{ margin: 0 }}>
        Beide Nummern bekommst du von deiner Steuerberatung.
      </p>
      <DatevPersonenkonten
        ab={ab}
        jahre={abYears}
        onChange={(jahr) => {
          setAb(jahr);
          setBestaetigt(false);
          setSaved(false);
        }}
      />
      {ab !== null && (
        <Field
          label="Sammelkreditor für Belege ohne Lieferant"
          hint="Ohne Nummer lehnt der Export einen Beleg ab, zu dem kein Lieferant aus den Kontakten gewählt ist, etwa einen Parkschein. Mit einer Nummer von 70000 bis 99999 bucht er alle solche Belege auf diesen einen Kreditor. Kein Kontakt bekommt die Nummer danach mehr."
          error={pruefung.error("sammelkreditor") ?? vergeben.fehler?.text}
          announceError={vergeben.fehler?.ansagen ?? false}
        >
          {(control) => (
            <input
              {...control}
              ref={vergeben.feld}
              value={sammelkreditor}
              onChange={(e) => {
                setSammelkreditor(e.target.value.replace(/\D/g, ""));
                setBestaetigt(false);
                setSaved(false);
                vergeben.zuruecksetzen();
              }}
              inputMode="numeric"
              maxLength={5}
              autoComplete="off"
            />
          )}
        </Field>
      )}
      <DatevAusNummer
        an={ausNummer}
        onChange={(an) => {
          setAusNummer(an);
          setSaved(false);
        }}
      />
      {betroffen.length > 0 && <DatevBestaetigung jahre={betroffen} bestaetigt={bestaetigt} onChange={setBestaetigt} error={pruefung.error("bestaetigt")} />}
      <div className="actions">
        <button type="submit" className="btn" disabled={busy || saved}>
          Speichern
        </button>
      </div>
      <DatevDownload years={years} aktuellesJahr={numbers.aktuellesJahr} saved={saved} run={run} notice={notice} setNotice={setNotice} />
    </form>
  );
}

/**
 * Eine vergebene Nummer meldet der Server mit dem Feld „sammelkreditor“; sie steht am Feld statt unter der Karte, das
 * Feld bekommt danach den Fokus (DESIGN.md, Felder). `zuruecksetzen` bei jeder Eingabe.
 */
function useSammelkreditorFehler(busy: boolean) {
  const feld = useRef<HTMLInputElement | null>(null);
  const [fehler, setFehler] = useState<{ text: string; ansagen: boolean } | null>(null);
  const [fokus, setFokus] = useState(false);
  useEffect(() => {
    if (busy || !fokus) return;
    feld.current?.focus();
    setFokus(false);
  }, [busy, fokus]);
  async function versuche(work: () => Promise<unknown>): Promise<boolean> {
    setFehler(null);
    try {
      await work();
      return true;
    } catch (error) {
      if (!fehlerFelder(error).includes("sammelkreditor")) throw error;
      // Stand der Fokus schon im Feld (mit Enter abgeschickt), sagt das Feld den Fehler an
      setFehler({ text: errorMessage(error), ansagen: document.activeElement === feld.current });
      setFokus(true);
      return false;
    }
  }
  return { feld, fehler, versuche, zuruecksetzen: () => setFehler(null) };
}

/** Berater- und Mandantennummer; nur Ziffern */
function DatevNummern({
  beraterNr,
  mandantNr,
  onChange,
}: {
  beraterNr: string;
  mandantNr: string;
  onChange: (patch: { beraterNr?: string; mandantNr?: string }) => void;
}) {
  return (
    <div className="form-grid">
      <Field label="Beraternummer">
        {(control) => (
          <input
            {...control}
            value={beraterNr}
            onChange={(e) => onChange({ beraterNr: e.target.value.replace(/\D/g, "") })}
            inputMode="numeric"
            maxLength={7}
            required
          />
        )}
      </Field>
      <Field label="Mandantennummer">
        {(control) => (
          <input
            {...control}
            value={mandantNr}
            onChange={(e) => onChange({ mandantNr: e.target.value.replace(/\D/g, "") })}
            inputMode="numeric"
            maxLength={5}
            required
          />
        )}
      </Field>
    </div>
  );
}

/** Ab welchem Jahr der Stapel Personenkonten statt der Sammelkonten nennt */
function DatevPersonenkonten({ ab, jahre, onChange }: { ab: number | null; jahre: number[]; onChange: (ab: number | null) => void }) {
  return (
    <div className="field-group">
      <Field label="DATEV-Personenkonten" describedBy="personenkonten-hint">
        {(control) => (
          <select {...control} value={ab ?? ""} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
            <option value="">nicht verwenden (Sammelkonten)</option>
            {jahre.map((y) => (
              <option key={y} value={y}>
                ab {y}
              </option>
            ))}
          </select>
        )}
      </Field>
      <p id="personenkonten-hint" className="field-hint">
        Statt der Sammelkonten für Forderungen und Verbindlichkeiten steht im Stapel der Debitor des Kunden bzw. der Kreditor des Lieferanten, wie am Kontakt
        eingetragen. Gilt ab Jahresbeginn; ab dem ersten Export ist die Nummer am Kontakt fest.
      </p>
    </div>
  );
}

/** Gilt auch ohne Personenkonten im Stapel, für „Nummer vergeben“ am Kontakt; deshalb immer sichtbar (#4174) */
function DatevAusNummer({ an, onChange }: { an: boolean; onChange: (an: boolean) => void }) {
  const hintId = useId();
  const { debitor, kreditor } = PERSONENKONTO_BEREICH;
  return (
    <div className="checkbox-hinted">
      <label className="checkbox">
        <input type="checkbox" checked={an} onChange={(e) => onChange(e.target.checked)} aria-describedby={hintId} />
        Debitor und Kreditor aus Kunden- und Lieferantennummer
      </label>
      <span id={hintId} className="field-hint">
        Beim Export und bei „Nummer vergeben“ am Kontakt wird dessen Nummer zum Personenkonto, wenn sie frei ist und fünf Ziffern hat (Debitor {debitor.von} bis{" "}
        {debitor.bis}, Kreditor {kreditor.von} bis {kreditor.bis}), sonst die nächste freie. Steht als Lieferantennummer deine Kundennummer beim Lieferanten,
        wird sie zum Kreditor. Vergebene Nummern bleiben.
      </span>
    </div>
  );
}

/** Das Kästchen steht ohne Field und zeigt seinen Fehler selbst (DESIGN.md, Gesperrte Knöpfe) */
function DatevBestaetigung({
  jahre,
  bestaetigt,
  onChange,
  error,
}: {
  jahre: number[];
  bestaetigt: boolean;
  onChange: (wert: boolean) => void;
  error?: string;
}) {
  const errorId = useId();
  return (
    <div className="checkbox-hinted">
      <label className="checkbox">
        <input
          type="checkbox"
          checked={bestaetigt}
          onChange={(e) => onChange(e.target.checked)}
          required
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
        />
        Der Stapel für {jahre.join(", ")} hat schon Buchungen und sieht danach anders aus. Einen schon abgegebenen stimme ich mit der Steuerberatung ab.
      </label>
      {error && (
        <span id={errorId} className="field-error">
          {error}
        </span>
      )}
    </div>
  );
}
