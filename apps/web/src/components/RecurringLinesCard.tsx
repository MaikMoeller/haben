import { TAX_TREATMENTS } from "@haben/core";
import type { Dispatch, SetStateAction } from "react";
import type { ArticleOption } from "./ArticleCombobox.tsx";
import { SERIE_NAMEN, SERIE_PLATZHALTER } from "./beleg-platzhalter-werte.ts";
import { PREIS_AUSBLENDEN_HINWEIS } from "./LineLayout.tsx";
import { LinesCard } from "./LinesCard.tsx";
import type { FormState } from "./RecurringFormParts.tsx";
import type { LineState, ParsedLine } from "./RecurringLines.tsx";
import type { TextBlockOption } from "./TextBlockField.tsx";

/** Positionen der Vorlage mit Kopf- und Fußtext; die Platzhalter für den Zeitraum gelten auch in den Positionen */
export function RecurringLinesCard(props: {
  v: FormState;
  set: (patch: Partial<FormState>) => void;
  lines: LineState[];
  setLines: Dispatch<SetStateAction<LineState[]>>;
  parsed: ParsedLine[];
  special: boolean;
  units: readonly string[];
  /** Artikel mit der Sprache des Kunden für ihre Texte */
  catalog: { articles: ArticleOption[]; language: "de" | "en" };
  error: (key: string) => string | undefined;
  textBlocks: TextBlockOption[];
  arbeitskosten: boolean;
}) {
  const { v, set } = props;
  return (
    <LinesCard
      duplizieren
      pflichtfelder
      positionen={{ lines: props.lines, setLines: props.setLines, parsed: props.parsed }}
      preise={{
        special: props.special,
        assetDisposal: v.taxDetails?.assetDisposal ?? false,
        priceMode: TAX_TREATMENTS[v.taxTreatment].showsVat ? v.priceMode : null,
        setPriceMode: (priceMode) => set({ priceMode }),
      }}
      units={props.units}
      catalog={{ ...props.catalog, mitRabatt: false }}
      error={props.error}
      texte={{
        intro: v.intro,
        note: v.note,
        setIntro: (intro) => set({ intro }),
        setNote: (note) => set({ note }),
        blocks: props.textBlocks,
        contactId: v.contactId || null,
        platzhalterHinweis:
          "Platzhalter wie {monat} oder {jahr} setzt Haben in jede Rechnung ein, auch in Überschrift, Textzeile, Bezeichnung und Beschreibung.",
        platzhalter: SERIE_PLATZHALTER,
        platzhalterNamen: SERIE_NAMEN,
      }}
      gegliedert={{ an: v.groupedNumbering, setAn: (groupedNumbering) => set({ groupedNumbering }) }}
      arbeitskosten={props.arbeitskosten}
      preisHinweis={PREIS_AUSBLENDEN_HINWEIS}
      summe="Gesamtbetrag"
    />
  );
}
