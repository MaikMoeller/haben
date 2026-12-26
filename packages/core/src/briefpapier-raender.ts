import { legalStelle } from "./footer-legal.ts";
import { eingebautesLayout, layoutOptionen } from "./layout-katalog.ts";
import { LAYOUT_DOCUMENT_TYPES, type LayoutDocumentType, type LetterheadDesign, type LetterheadDesignInput } from "./letterhead-design.ts";

/*
 * Eigene Ränder neben dem Briefpapier (#665): Trägt das Briefpapier rechts oder links einen Streifen, etwa mit den
 * Firmendaten, wird der Inhalt schmaler und steht daneben. Ganze Millimeter von der Blattkante, auf allen Seiten.
 */

/** Ränder der eingebauten Layouts in mm (DIN 5008 Form B); gelten, wo kein eigener gesetzt ist */
export const LAYOUT_RAENDER = { links: 25, rechts: 20 } as const;

/** Ohne Briefpapier gilt alles wieder wie im Layout; ein neues soll weder Fuß noch Ränder unbemerkt ändern */
export const OHNE_BRIEFPAPIER = { footerHidden: false, backgroundMarginLeft: null, backgroundMarginRight: null } satisfies LetterheadDesignInput;

const BLATTBREITE = 210;
/** Eigene Festlegung mit Reserve: Viele Drucker lassen am Blattrand ein paar Millimeter frei */
const RAND_MIN = 10;
/** So breit wie der Brief neben der Randspalte von Elegant und Atelier; schmaler blieben neben Menge und Beträgen keine lesbaren Zeilen */
const INHALT_MIN = 125;
const RAENDER_MAX = BLATTBREITE - INHALT_MIN;
const RAND_MAX = RAENDER_MAX - RAND_MIN;

export interface BriefpapierRaender {
  links: number;
  rechts: number;
}

type RandWahl = Partial<Pick<LetterheadDesign, "backgroundMarginLeft" | "backgroundMarginRight">>;

const zuKlein = `Zu klein: mindestens ${RAND_MIN}\u00a0mm, oder lass das Feld leer.`;
const zuBreit = (hoechstens: number) => `Zu breit: höchstens ${hoechstens}\u00a0mm, sonst bleiben für den Inhalt keine ${INHALT_MIN}\u00a0mm.`;

/** Warum sich die Ränder nicht verwenden lassen, je Seite; null = in Ordnung. Reicht die Breite nicht, meldet es der größere Rand */
export function raenderFehler(wahl: RandWahl): { links: string | null; rechts: string | null } {
  const { links, rechts } = mitVorgaben(wahl);
  const { max } = randGrenzen(wahl);
  const einzeln = (rand: number, hoechstens: number) => (rand < RAND_MIN ? zuKlein : rand > RAND_MAX ? zuBreit(hoechstens) : null);
  const fehler = { links: einzeln(links, max.links), rechts: einzeln(rechts, max.rechts) };
  if (fehler.links || fehler.rechts || links + rechts <= RAENDER_MAX) return fehler;
  return links > rechts ? { links: zuBreit(max.links), rechts: null } : { links: null, rechts: zuBreit(max.rechts) };
}

/** Zulässige Werte je Seite in mm, die obere Grenze neben dem jetzigen Rand der anderen; ist der selbst unzulässig, neben dessen Vorgabe */
export function randGrenzen(wahl: RandWahl): { min: number; max: BriefpapierRaender } {
  const { links, rechts } = mitVorgaben(wahl);
  const daneben = (rand: number, vorgabe: number) => RAENDER_MAX - (rand >= RAND_MIN && rand <= RAND_MAX ? rand : vorgabe);
  return { min: RAND_MIN, max: { links: daneben(rechts, LAYOUT_RAENDER.rechts), rechts: daneben(links, LAYOUT_RAENDER.links) } };
}

const mitVorgaben = (wahl: RandWahl): BriefpapierRaender => ({
  links: wahl.backgroundMarginLeft ?? LAYOUT_RAENDER.links,
  rechts: wahl.backgroundMarginRight ?? LAYOUT_RAENDER.rechts,
});

/** Die Ränder, sobald einer gesetzt ist; null = wie im Layout, auch bei Unzulässigem, etwa während der Eingabe neben der Vorschau */
export function briefpapierRaender(wahl: RandWahl): BriefpapierRaender | null {
  if ((wahl.backgroundMarginLeft ?? null) === null && (wahl.backgroundMarginRight ?? null) === null) return null;
  const { links, rechts } = raenderFehler(wahl);
  return links || rechts ? null : mitVorgaben(wahl);
}

/**
 * Belegarten, deren eingebautes Layout die Angaben in eine Randspalte setzt (Elegant, Atelier): Sie füllt das Blatt bis
 * zum rechten Rand, eigene Ränder wirken dort nicht.
 */
export function belegeMitRandspalte({ layouts, layoutOptions }: Pick<LetterheadDesign, "layouts" | "layoutOptions">): LayoutDocumentType[] {
  return LAYOUT_DOCUMENT_TYPES.filter((type) => {
    const ref = layouts[type];
    const layout = ref.kind === "eingebaut" ? eingebautesLayout(ref.id) : undefined;
    return layout !== undefined && legalStelle(layout, layoutOptionen(layout, layoutOptions[layout.id]), "layout") === "rand";
  });
}
