import { useId } from "react";
import {
  belegeMitRandspalte,
  LAYOUT_RAENDER,
  type LayoutDocumentType,
  type LetterheadDesign,
  type LetterheadDesignInput,
  raenderFehler,
  randGrenzen,
} from "@haben/core";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import { Field } from "./Field.tsx";
import { layoutHint, LayoutHintText, layoutHintId, type LayoutHints } from "./LayoutHint.tsx";

type RandSeite = "links" | "rechts";

const FELDER = [
  { seite: "links", key: "backgroundMarginLeft", label: "Rand links (mm)" },
  { seite: "rechts", key: "backgroundMarginRight", label: "Rand rechts (mm)" },
] as const;

/** Prüfung der Ränder beim Speichern, ohne Briefpapier keine; `form` gehört an das Element um die Felder */
export const useRaenderPruefung = (design: LetterheadDesign, briefpapier: string | null) =>
  useSubmitCheck<RandSeite>(briefpapier ? raenderFehler(design) : { links: null, rechts: null });

/** Erste Zahl der Eingabe, höchstens zwei Ziffern: Aus „55,5“ oder „55 mm“ wird 55, nicht 555 */
export function randAusEingabe(text: string): number | null {
  const ziffern = /\d{1,2}/.exec(text)?.[0];
  return ziffern === undefined ? null : Number(ziffern);
}

const BELEGE: Record<LayoutDocumentType, string> = {
  rechnung: "Rechnungen",
  angebot: "Angebote",
  auftragsbestaetigung: "Auftragsbestätigungen",
  lieferschein: "Lieferscheine",
  mahnung: "Mahnungen",
};

/** Belegarten, deren Layout die Angaben in eine Randspalte setzt: Dort wirken eigene Ränder nicht */
function randspaltenHinweis(design: LetterheadDesign, nur: LayoutDocumentType | undefined): string | null {
  const arten = belegeMitRandspalte(design).filter((art) => nur === undefined || art === nur);
  if (arten.length === 0) return null;
  const wo = new Intl.ListFormat("de").format(arten.map((art) => BELEGE[art]));
  return `Die Ränder wirken nicht auf ${wo}: Dort steht der Fuß in der Randspalte. Wähle im Layout beim Fuß „Unten“.`;
}

/** Rand links und rechts neben dem Briefpapier (#665): in der Karte „Briefpapier“ und neben der Vorschau */
export function RandFelder({
  design,
  onChange,
  error,
  hints,
  disabled = false,
  art,
}: {
  design: LetterheadDesign;
  onChange: (input: LetterheadDesignInput) => void;
  error: (seite: RandSeite) => string | undefined;
  hints?: LayoutHints | undefined;
  /** Während des Speicherns */
  disabled?: boolean;
  /** Belegart der Vorschau; ohne sie nennt der Hinweis alle Belegarten */
  art?: LayoutDocumentType;
}) {
  const id = useId();
  const hint = layoutHint(hints, "backgroundMargins");
  const grenzen = randGrenzen(design);
  const fehler = raenderFehler(design);
  // Zu breit steht gleich beim Tippen da, denn die Vorschau zeigt dann wieder die üblichen Ränder. Zu klein kann noch werden
  const meldung = (seite: RandSeite, rand: number | null) => error(seite) ?? (rand !== null && rand >= grenzen.min ? (fehler[seite] ?? undefined) : undefined);
  const randspalte = randspaltenHinweis(design, art);
  const describedBy = [layoutHintId("backgroundMargins", hint), randspalte && `${id}-randspalte`, `${id}-zweck`].filter(Boolean).join(" ");
  return (
    <div className="rand-felder">
      <div className="rand-felder-paar">
        {FELDER.map(({ seite, key, label }) => (
          <Field
            key={key}
            label={label}
            hint={meldung(seite, design[key]) ? undefined : `${grenzen.min} bis ${grenzen.max[seite]}\u00a0mm, leer ${LAYOUT_RAENDER[seite]}\u00a0mm`}
            error={meldung(seite, design[key])}
            describedBy={describedBy}
          >
            {(control) => (
              <input
                {...control}
                inputMode="numeric"
                autoComplete="off"
                value={design[key] ?? ""}
                disabled={disabled || hint?.aus}
                onChange={(event) => onChange({ [key]: randAusEingabe(event.target.value) })}
              />
            )}
          </Field>
        ))}
      </div>
      <p id={`${id}-zweck`} className="small muted">
        Abstand des Inhalts vom Blattrand, damit er neben einen bedruckten Streifen passt. Gilt auch für Folgeseiten ohne Briefpapier. Das Anschriftfeld bleibt
        im Fenster des Umschlags.
      </p>
      <div id={`${id}-randspalte`} className="field-hint" aria-live="polite">
        {randspalte}
      </div>
      <LayoutHintText option="backgroundMargins" hint={hint} />
    </div>
  );
}
