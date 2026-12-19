import { germanDay, MONTHS, kalenderjahr } from "@haben/core";
import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { addMonths, initialDay, keyStep, monthJump, monthWeeks, outsideBounds, parseIso, yearPageStart } from "../lib/date-input.ts";
import { formatMonthValue } from "../lib/month-picker.ts";
import { Icon } from "./Icon.tsx";
import { JahreAnsicht, MonateAnsicht } from "./DatumKalenderRaster.tsx";

const tagesName = new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const WOCHENTAGE = [
  ["Mo", "Montag"],
  ["Di", "Dienstag"],
  ["Mi", "Mittwoch"],
  ["Do", "Donnerstag"],
  ["Fr", "Freitag"],
  ["Sa", "Samstag"],
  ["So", "Sonntag"],
] as const;

/** „Dienstag, 3. November 2026“: Name eines Tags im Kalender, enthält die sichtbare Zahl (WCAG 2.5.3) */
function nameDesTags(tag: string): string {
  const datum = parseIso(tag);
  if (!datum) return tag;
  const d = new Date(0);
  d.setUTCFullYear(datum.year, datum.month - 1, datum.day);
  return tagesName.format(d);
}

/** Was der Kalender zeigt: die Tage, die zwölf Monate eines Jahres oder zwölf Jahre ab `start` mit `jahr` gewählt */
type Ansicht = { art: "tage" } | { art: "monate"; jahr: number } | { art: "jahre"; start: number; jahr: number };

type KalenderEigenschaften = {
  wert: string;
  min?: string;
  max?: string;
  tagRef: RefObject<HTMLButtonElement | null>;
  waehle: (tag: string) => void;
  entwurf: string | null;
};

/**
 * Monat mit Wechsel und Tagesraster (Montag zuerst). Der Fokus steht auf einem Tag (wandernder `tabIndex`): dem gewählten,
 * sonst heute, in die Grenzen gerückt. Tasten nach `keyStep`; Enter und Leertaste wählen über den Knopf selbst. Der
 * Monatstitel öffnet an derselben Stelle das Raster der Monatsauswahl (`MonthGrid`), dessen Jahr das Raster der Jahre:
 * Ein Jahr führt zurück zu den Monaten, ein Monat mit demselben Tag zurück zu den Tagen, Esc ohne Wechsel eine Stufe
 * zurück zum Knopf, der sie geöffnet hat.
 */
export function Kalender({ wert, entwurf, min, max, tagRef, waehle }: KalenderEigenschaften) {
  const heute = germanDay(new Date());
  const [fokus, setFokus] = useState(() => initialDay(wert, heute, min, max, entwurf));
  const [ansicht, setAnsicht] = useState<Ansicht>({ art: "tage" });
  // Wohin der Fokus nach dem nächsten Rendern geht: nach einer Taste im Raster oder einem Wechsel der Ansicht. Der
  // Monatswechsel per Pfeilknopf lässt ihn auf dem Knopf
  const fokusNach = useRef<RefObject<HTMLButtonElement | null> | null>(null);
  const titelRef = useRef<HTMLButtonElement>(null);
  const monatRef = useRef<HTMLButtonElement>(null);
  const jahrRef = useRef<HTMLButtonElement>(null);
  const jahreRef = useRef<HTMLButtonElement>(null);
  const titelId = useId();
  const { year, month } = parseIso(fokus) ?? { year: 0, month: 1 };

  useEffect(() => {
    tagRef.current?.focus({ preventScroll: true });
  }, [tagRef]);

  useEffect(() => {
    const ziel = fokusNach.current;
    fokusNach.current = null;
    ziel?.current?.focus({ preventScroll: true });
  });

  function zeige(neu: Ansicht, ziel: RefObject<HTMLButtonElement | null>) {
    fokusNach.current = ziel;
    setAnsicht(neu);
  }

  function zeigeTage(neu: string | null) {
    if (neu) setFokus(neu);
    zeige({ art: "tage" }, neu ? tagRef : titelRef);
  }

  if (ansicht.art === "jahre")
    return (
      <JahreAnsicht
        start={ansicht.start}
        jahr={ansicht.jahr}
        min={min}
        max={max}
        setStart={(start) => setAnsicht({ ...ansicht, start })}
        waehle={(jahr) => zeige({ art: "monate", jahr }, jahrRef)}
        zurueck={(jahr) => zeige({ art: "monate", jahr }, jahrRef)}
        jahreRef={jahreRef}
        fokusNach={fokusNach}
      />
    );

  if (ansicht.art === "monate")
    return (
      <MonateAnsicht
        monat={formatMonthValue(year, month)}
        jahr={ansicht.jahr}
        setJahr={(jahr) => setAnsicht({ art: "monate", jahr })}
        min={min}
        max={max}
        monatRef={monatRef}
        jahrRef={jahrRef}
        jahre={() => zeige({ art: "jahre", start: yearPageStart(ansicht.jahr), jahr: ansicht.jahr }, jahreRef)}
        waehle={(ym) => zeigeTage(monthJump(fokus, kalenderjahr(ym), Number(ym.slice(5, 7)), min, max))}
        zurueck={() => zeigeTage(null)}
      />
    );

  return (
    <div className="datumfeld-kalender-inhalt">
      <MonatsKopf
        fokus={fokus}
        min={min}
        max={max}
        titelRef={titelRef}
        titelId={titelId}
        blaettern={(ziel, gesperrt) => {
          // Sperrt sich der Pfeil an der Grenze, verlöre er den Fokus (und Esc das Feld): dann auf den Tag
          if (gesperrt) fokusNach.current = tagRef;
          setFokus(ziel);
        }}
        monate={() => zeige({ art: "monate", jahr: year }, monatRef)}
      />
      <TageRaster
        titelId={titelId}
        fokus={fokus}
        wert={wert}
        heute={heute}
        min={min}
        max={max}
        tagRef={tagRef}
        waehle={waehle}
        gehe={(neu) => {
          fokusNach.current = tagRef;
          setFokus(neu);
        }}
      />
    </div>
  );
}
/** Monat zwischen zwei Pfeilen; der Monat ist der Knopf zum Raster der Monate */
function MonatsKopf({
  fokus,
  min,
  max,
  titelRef,
  titelId,
  blaettern,
  monate,
}: {
  fokus: string;
  min?: string;
  max?: string;
  titelRef: RefObject<HTMLButtonElement | null>;
  titelId: string;
  /** Neuer Tag nach einem Pfeil; `gesperrt`, wenn sich der Pfeil damit an der Grenze sperrt */
  blaettern: (ziel: string, gesperrt: boolean) => void;
  monate: () => void;
}) {
  const { year, month } = parseIso(fokus) ?? { year: 0, month: 1 };
  const monatsErster = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
  const zurueckGesperrt = (erster: string) => Boolean(min && erster <= min);
  const weiterGesperrt = (erster: string) => Boolean(max && addMonths(erster, 1) > max);

  function pfeil(schritt: number) {
    const neu = addMonths(fokus, schritt);
    const ziel = min && neu < min ? min : max && neu > max ? max : neu;
    const erster = `${ziel.slice(0, 7)}-01`;
    blaettern(ziel, schritt < 0 ? zurueckGesperrt(erster) : weiterGesperrt(erster));
  }

  return (
    <div className="month-picker-header">
      <button
        type="button"
        className="btn btn-ghost btn-icon btn-sm"
        aria-label="Vorheriger Monat"
        disabled={zurueckGesperrt(monatsErster)}
        onClick={() => pfeil(-1)}
      >
        <Icon name="chevron-left" size={16} />
      </button>
      <button
        ref={titelRef}
        type="button"
        className="btn btn-ghost btn-sm datumfeld-titel"
        aria-label={`${MONTHS[month - 1]} ${year}, Monat und Jahr wählen`}
        onClick={monate}
      >
        {MONTHS[month - 1]} {year}
        <Icon name="chevron-down" size={14} />
      </button>
      {/* Name des Rasters und Ansage beim Blättern: Der Knopf heißt „… wählen“, und in ihm läse kein Screenreader vor */}
      <span id={titelId} className="visually-hidden" aria-live="polite">
        {MONTHS[month - 1]} {year}
      </span>
      <button
        type="button"
        className="btn btn-ghost btn-icon btn-sm"
        aria-label="Nächster Monat"
        disabled={weiterGesperrt(monatsErster)}
        onClick={() => pfeil(1)}
      >
        <Icon name="chevron-right" size={16} />
      </button>
    </div>
  );
}

/** Die Wochen des Monats von `fokus`, Montag zuerst; die Pfeiltasten führen über `gehe` zu einem anderen Tag */
function TageRaster({
  titelId,
  fokus,
  wert,
  heute,
  min,
  max,
  tagRef,
  waehle,
  gehe,
}: {
  titelId: string;
  fokus: string;
  wert: string;
  heute: string;
  min?: string;
  max?: string;
  tagRef: RefObject<HTMLButtonElement | null>;
  waehle: (tag: string) => void;
  gehe: (tag: string) => void;
}) {
  const { year, month } = parseIso(fokus) ?? { year: 0, month: 1 };
  return (
    <table className="datumfeld-raster" aria-labelledby={titelId}>
      <thead>
        <tr>
          {WOCHENTAGE.map(([kurz, lang]) => (
            <th key={kurz} scope="col" abbr={lang}>
              {kurz}
            </th>
          ))}
        </tr>
      </thead>
      <tbody
        onKeyDown={(event) => {
          const neu = keyStep(fokus, event.key, event.shiftKey, min, max);
          if (neu === null) return;
          event.preventDefault();
          gehe(neu);
        }}
      >
        {monthWeeks(year, month).map((woche) => (
          <tr key={woche.find(Boolean)}>
            {woche.map((tag, stelle) =>
              tag === null ? (
                <td key={stelle} />
              ) : (
                <td key={tag}>
                  <button
                    ref={tag === fokus ? tagRef : undefined}
                    type="button"
                    className="datumfeld-tag"
                    tabIndex={tag === fokus ? 0 : -1}
                    aria-label={nameDesTags(tag)}
                    aria-pressed={tag === wert}
                    aria-current={tag === heute ? "date" : undefined}
                    disabled={outsideBounds(tag, min, max)}
                    onClick={() => waehle(tag)}
                  >
                    {Number(tag.slice(-2))}
                  </button>
                </td>
              ),
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
