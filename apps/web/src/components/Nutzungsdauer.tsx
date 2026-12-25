import { AFA_NR_COMPUTER, AFA_TABELLE, type AfaEintrag, ASSET_KINDS, ASSET_METHODS, type AssetKind } from "@haben/core";
import { type ReactNode, useRef, useState } from "react";
import { COMBOBOX_LIMIT, normalize, searchOptions, type SearchResult } from "../lib/combobox.ts";
import { parseUsefulLifeMonths } from "../lib/format.ts";
import { Combobox } from "./Combobox.tsx";
import { Field } from "./Field.tsx";

const MEHRZAHL = ["e", "er", "en", "n", "s", "se"];

/** Gleiches Wort in Einzahl oder Mehrzahl: „Regale“ und „Regal“, „Lastenräder“ und „Lastenrad“ (`normalize` nimmt die Umlaute) */
const gleichesWort = (a: string, b: string) => a === b || MEHRZAHL.some((endung) => a === b + endung || b === a + endung);

/** Ob das ganze Stichwort getippt ist, Wort für Wort */
function istStichwort(stichwort: string, query: string): boolean {
  const [soll, ist] = [stichwort, query].map((text) => normalize(text).trim().split(/\s+/)) as [string[], string[]];
  return soll.length === ist.length && soll.every((wort, i) => gleichesWort(wort, ist[i]!));
}

/**
 * Sucht nach Name, Stichwort oder Nummer. Ein ganz getipptes Stichwort steht vorn, auch in der Mehrzahl: Bei „Auto“ kämen
 * sonst Autowaschanlagen und alle Automaten vor dem Pkw, bei „Schränke“ nur Stahl- und Kühlschränke.
 */
export function afaSuche(query: string): SearchResult<AfaEintrag> {
  const genau = AFA_TABELLE.filter((e) => e.stichworte.some((wort) => istStichwort(wort, query)));
  const rest = searchOptions(
    AFA_TABELLE.filter((e) => !genau.includes(e)),
    query,
    (e) => [e.name, ...e.stichworte, e.nr],
  );
  return { hits: [...genau, ...rest.hits].slice(0, COMBOBOX_LIMIT), total: genau.length + rest.total };
}

/** Stichwörter, über die die Suche den Eintrag gefunden hat; sie stehen in der Liste neben den Jahren („Mobilfunkendgeräte“ zu „Handy“) */
export function passendeStichworte(eintrag: AfaEintrag, query: string): string[] {
  const woerter = normalize(query).split(/\s+/).filter(Boolean);
  return eintrag.stichworte.filter((wort) => istStichwort(wort, query) || woerter.some((w) => normalize(wort).includes(w)));
}

/** Woher die Jahre im Feld kommen: aus einem gewählten Eintrag, selbst getippt oder schon vorher da (Vorschlag der Art, gespeichert) */
type Herkunft = AfaEintrag | "selbst" | null;

/**
 * Ob die Wahl die Nutzungsdauer gleich einträgt: nur in ein leeres Feld oder über einen Vorschlag, den der Art oder den eine
 * frühere Wahl eingetragen hat. Jeder andere Wert bleibt stehen (#2162). Ein gespeicherter Wert, der dem Vorschlag der Art
 * gleicht, zählt als Vorschlag. Haben trägt den Vorschlag nur bei linearer Abschreibung ein, die 1 für Computer also nie.
 */
export function uebernimmtSofort(years: string, kind: AssetKind, herkunft: Herkunft): boolean {
  if (years.trim() === "") return true;
  if (herkunft === "selbst") return false;
  const { method, usefulLifeYears } = ASSET_KINDS[kind];
  const monate = parseUsefulLifeMonths(years);
  return monate !== null && [method === "linear" && usefulLifeYears, herkunft?.jahre].some((jahre) => jahre && jahre * 12 === monate);
}

/**
 * „Nutzungsdauer in Jahren“ mit der Suche in der amtlichen AfA-Tabelle, in der Anlage und im Beleg gleich. Gespeichert wird
 * nur die Nutzungsdauer, der gewählte Eintrag nicht. Eine andere Art fängt von vorn an, ihre Nutzungsdauer setzt das Formular.
 */
export function Nutzungsdauer(props: NutzungsdauerProps) {
  return <FeldMitSuche key={props.kind} {...props} />;
}

interface NutzungsdauerProps {
  kind: AssetKind;
  years: string;
  onYears: (years: string) => void;
  error?: ReactNode;
  /** Gesperrt gibt es nichts vorzuschlagen, die Suche fehlt dann */
  disabled?: boolean;
}

function FeldMitSuche({ kind, years, onYears, error, disabled = false }: NutzungsdauerProps) {
  const feld = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [gewaehlt, setGewaehlt] = useState<AfaEintrag | null>(null);
  const [herkunft, setHerkunft] = useState<Herkunft>(null);

  function uebernimm(eintrag: AfaEintrag) {
    setHerkunft(eintrag);
    // Für Computer gilt die Tabelle nicht mehr; ein Vorschlag für etwas anderes bleibt aber auch nicht stehen
    onYears(eintrag.nr === AFA_NR_COMPUTER ? "" : String(eintrag.jahre));
  }

  function waehle(eintrag: AfaEintrag) {
    setQuery(null);
    setGewaehlt(eintrag);
    if (uebernimmtSofort(years, kind, herkunft)) uebernimm(eintrag);
  }

  return (
    <>
      <Field label="Nutzungsdauer in Jahren" error={error}>
        {(control) => (
          <input
            {...control}
            ref={feld}
            inputMode="decimal"
            value={years}
            onChange={(e) => {
              setHerkunft("selbst");
              onYears(e.target.value);
            }}
            disabled={disabled}
          />
        )}
      </Field>
      {!disabled && (
        <Field
          label="Eintrag in der AfA-Tabelle"
          style={{ gridColumn: "1 / -1" }}
          announceHint
          hint={
            gewaehlt && (
              <TabellenHinweis
                eintrag={gewaehlt}
                years={years}
                onUebernehmen={() => {
                  uebernimm(gewaehlt);
                  // Der Knopf verschwindet, weiter geht es am gefüllten Feld
                  feld.current?.focus();
                }}
              />
            )
          }
        >
          {(control) => (
            <Combobox
              {...control}
              commitOnTab
              value={query ?? gewaehlt?.name ?? ""}
              onInput={setQuery}
              search={() => afaSuche(query ?? "")}
              describe={(e) => ({
                key: e.nr,
                label: e.name,
                meta: [e.nr === AFA_NR_COMPUTER ? "nur bis 2020" : `${e.jahre} Jahre`, ...passendeStichworte(e, query ?? "")].join(" · "),
                selected: e.nr === gewaehlt?.nr,
              })}
              onPick={waehle}
              noHits="Kein Treffer. Such allgemeiner, etwa „Säge“, oder trag die Nutzungsdauer selbst ein."
              placeholder="Suchen, z. B. Anhänger, Regal"
              onBlur={() => {
                if (query?.trim() === "") setGewaehlt(null);
                setQuery(null);
              }}
            />
          )}
        </Field>
      )}
    </>
  );
}

/**
 * Was die Tabelle sagt, mit „übernehmen“, solange im Feld etwas anderes steht. Jeder Satz ist ein einziger Text: Die Ansage
 * nennt nur, was sich ändert, und das wären sonst allein die Zahlen.
 */
export function TabellenHinweis({ eintrag, years, onUebernehmen }: { eintrag: AfaEintrag; years: string; onUebernehmen: () => void }) {
  if (eintrag.nr === AFA_NR_COMPUTER) {
    return `Die ${eintrag.jahre} Jahre der AfA-Tabelle (Nr. ${eintrag.nr}) gelten seit 2021 nicht mehr. Für Computer und Zubehör gibt es die Abschreibung „${ASSET_METHODS.digital}“.`;
  }
  if (parseUsefulLifeMonths(years) === eintrag.jahre * 12) return `Eingetragen: ${eintrag.jahre} Jahre laut AfA-Tabelle (Nr. ${eintrag.nr}).`;
  return (
    <>
      {`Laut AfA-Tabelle ${eintrag.jahre} Jahre (Nr. ${eintrag.nr}), `}
      <button type="button" className="link-button" aria-label={`${eintrag.jahre} Jahre übernehmen`} onClick={onUebernehmen}>
        übernehmen
      </button>
      .
    </>
  );
}
