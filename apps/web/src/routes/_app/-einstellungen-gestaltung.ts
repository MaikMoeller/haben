import { getFonts } from "../../server/functions/schriften.ts";
import { getLayouts } from "../../server/functions/layouts.ts";
import { getBackground, getFooterPreview, getLetterheadDesign, getLogo } from "../../server/functions/logo.ts";

/** Beleggestaltung: Logo, Briefpapier, Gestaltung, Layouts und Vorschau der Fußzeile */
export async function loadGestaltung() {
  const [logo, background, design, overview, fonts, footerPreview] = await Promise.all([
    getLogo(),
    getBackground(),
    getLetterheadDesign(),
    getLayouts(),
    getFonts(),
    getFooterPreview(),
  ]);
  return { logo, background, design, layouts: overview.layouts, layoutHints: overview.hints, fonts, footerPreview };
}
