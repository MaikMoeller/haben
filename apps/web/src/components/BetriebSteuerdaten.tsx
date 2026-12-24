import { BUNDESLAENDER, type Bundesland } from "@haben/core";
import { useEffect, useId, useRef, useState } from "react";
import { errorMessage, fehlerFelder } from "../lib/format.ts";
import { EinklappAbschnitt } from "./firma/EinklappAbschnitt.tsx";
import { Field } from "./Field.tsx";
import { Select } from "./Select.tsx";

/** Steuerdaten eines Betriebs für die Anlage EÜR (#484): alle Felder optional, ohne Angabe gelten die Firmendaten */
export interface BetriebSteuerWerte {
  steuernummer: string;
  bundesland: Bundesland | null;
  wIdnr: string;
}

const FELDER = ["steuernummer", "bundesland", "wIdnr"] as const;
type SteuerFeld = (typeof FELDER)[number];

export const steuerWerteAus = (
  betrieb: { steuernummer: string | null; bundesland: Bundesland | null; wIdnr: string | null },
  firmaLand: Bundesland | null,
): BetriebSteuerWerte => ({
  steuernummer: betrieb.steuernummer ?? "",
  bundesland: betrieb.bundesland ?? firmaLand,
  wIdnr: betrieb.wIdnr ?? "",
});

/** Was der Server speichert: eine leere Steuernummer entfernt sie samt Bundesland */
export const steuerWerteSenden = (werte: BetriebSteuerWerte) => ({
  steuernummer: werte.steuernummer.trim() || null,
  bundesland: werte.steuernummer.trim() ? werte.bundesland : null,
  wIdnr: werte.wIdnr.trim() || null,
});

const bundeslandOptionen = [{ value: "", label: "Bitte wählen" }, ...Object.entries(BUNDESLAENDER).map(([value, label]) => ({ value, label }))];
const bundeslandLesen = (value: string): Bundesland | null => (Object.keys(BUNDESLAENDER) as Bundesland[]).find((key) => key === value) ?? null;

/**
 * Antworten des Servers, die Steuernummer, Bundesland oder W-IdNr nennen, stehen am Feld (DESIGN.md, Felder). `versuche` gibt
 * jeden anderen Fehler weiter und `false` zurück, wenn die Arbeit selbst `false` meldet (etwa ein doppelter Name am Namensfeld).
 * Ist die Aktion durch, bekommt das erste Feld mit Fehler den Fokus; `ansagen`, wenn er schon dort stand (mit Enter abgeschickt):
 * Dann liest ihn nur `role="alert"` vor (`announceError`), sonst liest der Fokus ihn mit. `huelle` an das Element um die Felder hängen.
 */
export function useSteuerFehler(busy: boolean) {
  const huelle = useRef<HTMLDivElement | null>(null);
  const [fehler, setFehler] = useState<Partial<Record<SteuerFeld, { text: string; ansagen: boolean }>>>({});
  const [fokus, setFokus] = useState(false);
  useEffect(() => {
    if (busy || !fokus) return;
    huelle.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    setFokus(false);
  }, [busy, fokus]);
  async function versuche(work: () => Promise<unknown>): Promise<boolean> {
    setFehler({});
    try {
      return (await work()) !== false;
    } catch (error) {
      const felder = fehlerFelder(error).filter((feld): feld is SteuerFeld => (FELDER as readonly string[]).includes(feld));
      if (felder.length === 0) throw error;
      const text = errorMessage(error);
      const imFeld = (feld: SteuerFeld) => huelle.current?.querySelector(`[name="${feld}"]`) === document.activeElement;
      setFehler(Object.fromEntries(felder.map((feld) => [feld, { text, ansagen: imFeld(feld) }])));
      setFokus(true);
      return false;
    }
  }
  return { huelle, fehler, versuche, zuruecksetzen: (feld: SteuerFeld) => setFehler((alt) => ({ ...alt, [feld]: undefined })) };
}

/** Was hinter dem Titel steht, wenn der Abschnitt zu ist: die gesetzten Angaben */
const steuerKurz = (werte: BetriebSteuerWerte) =>
  [werte.steuernummer.trim() && `St.-Nr. ${werte.steuernummer.trim()}`, werte.wIdnr.trim() && `W-IdNr ${werte.wIdnr.trim()}`].filter(Boolean).join(", ");

/**
 * Eigene Steuernummer und W-IdNr sind selten (DESIGN.md, Felder): Der Abschnitt steht zu, solange nichts gesetzt ist, und klappt
 * mit einem Fehler vom Server auf. Das Bundesland gehört zur Steuernummer und erscheint erst mit ihr.
 */
export function BetriebSteuerdaten({
  werte,
  onChange,
  steuerFehler,
  busy,
  betrieb,
}: {
  werte: BetriebSteuerWerte;
  onChange: (werte: BetriebSteuerWerte) => void;
  steuerFehler: ReturnType<typeof useSteuerFehler>;
  busy: boolean;
  /** Name des Betriebs für den zugänglichen Namen der Felder im Bearbeiten-Formular; beim Anlegen leer */
  betrieb?: string;
}) {
  const { huelle, fehler, zuruecksetzen } = steuerFehler;
  const id = useId();
  const [offen, setOffen] = useState(Boolean(werte.steuernummer.trim() || werte.wIdnr.trim()));
  useEffect(() => {
    if (FELDER.some((feld) => fehler[feld])) setOffen(true);
  }, [fehler]);
  const von = betrieb ? ` von ${betrieb}` : "";
  return (
    <EinklappAbschnitt id={`${id}-steuer`} titel="Eigene Steuernummer und W-IdNr" kurz={steuerKurz(werte)} offen={offen} onOffen={setOffen}>
      <div ref={huelle} className="stack">
        <div className="form-row cols-2">
          <Field
            label={`Steuernummer${von}`}
            error={fehler.steuernummer?.text}
            hint="Nur, wenn der Betrieb eine eigene hat; sonst gilt die der Firma. Wie im Bescheid oder 13-stellig wie in ELSTER."
            announceError={fehler.steuernummer?.ansagen}
          >
            {(control) => (
              <input
                {...control}
                name="steuernummer"
                value={werte.steuernummer}
                maxLength={20}
                placeholder="z. B. 21/815/08150"
                className="mono"
                inputMode="numeric"
                spellCheck={false}
                autoCapitalize="off"
                autoComplete="off"
                onChange={(e) => {
                  onChange({ ...werte, steuernummer: e.target.value });
                  zuruecksetzen("steuernummer");
                }}
              />
            )}
          </Field>
          {werte.steuernummer.trim() && (
            <Field label={`Bundesland der Steuernummer${von}`} error={fehler.bundesland?.text} announceError={fehler.bundesland?.ansagen}>
              {(control) => (
                <Select
                  {...control}
                  name="bundesland"
                  value={werte.bundesland ?? ""}
                  onChange={(value) => {
                    onChange({ ...werte, bundesland: bundeslandLesen(value) });
                    zuruecksetzen("bundesland");
                  }}
                  options={bundeslandOptionen}
                  disabled={busy}
                />
              )}
            </Field>
          )}
        </div>
        <Field
          label={`W-IdNr${von}`}
          error={fehler.wIdnr?.text}
          hint="Wirtschafts-Identifikationsnummer mit Unterscheidungsmerkmal, etwa DE123456788-00001; nur, wenn sie bekannt ist."
          announceError={fehler.wIdnr?.ansagen}
        >
          {(control) => (
            <input
              {...control}
              name="wIdnr"
              value={werte.wIdnr}
              maxLength={17}
              className="mono"
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              onChange={(e) => {
                onChange({ ...werte, wIdnr: e.target.value });
                zuruecksetzen("wIdnr");
              }}
            />
          )}
        </Field>
      </div>
    </EinklappAbschnitt>
  );
}
