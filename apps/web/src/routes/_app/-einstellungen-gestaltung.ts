import { getFonts } from "../../server/functions/schriften.ts";
import { getLayouts } from "../../server/functions/layouts.ts";
import { getBackground, getFooterPreview, getLetterheadDesign, getLogo } from "../../server/functions/logo.ts";
import { getMarkenprofile } from "../../server/functions/markenprofile.ts";

/**
 * Beleggestaltung: Logo, Briefpapier, Gestaltung, Layouts und Vorschau der Fußzeile des gewählten Markenprofils (#245),
 * ohne Wahl des Standardprofils, dazu alle Profile
 */
export async function loadGestaltung(profil?: string) {
  const data = { profil: profil ?? null };
  const [logo, background, design, overview, fonts, footerPreview, markenprofile] = await Promise.all([
    getLogo({ data }),
    getBackground({ data }),
    getLetterheadDesign({ data }),
    getLayouts({ data }),
    getFonts(),
    getFooterPreview({ data }),
    getMarkenprofile(),
  ]);
  return { logo, background, design, layouts: overview.layouts, layoutHints: overview.hints, fonts, footerPreview, markenprofile };
}
