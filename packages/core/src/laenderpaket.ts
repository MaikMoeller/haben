import { type KilometergeldAnbieter, kilometergeldDE } from "./kilometergeld.ts";
import { landName } from "./laender.ts";
import { eigeneUstIdFehler, formatiereUstId } from "./zm.ts";

/**
 * Was ein Länderpaket an Stelle der deutschen Umsetzung liefern kann (#2359). Ein Fork wie Haben AT ersetzt die
 * länderspezifischen Felder in `apps/web/src/lib/land.ts` über `{ ...LAND_DE, ... }`. Was nicht überschrieben wird,
 * bleibt deutsch.
 */
export interface Land {
  kilometergeld: KilometergeldAnbieter;
  inland: string;
  firmenPlz: {
    muster: RegExp;
    meldung: string;
  };
  eigeneUstId: {
    muster: RegExp;
    meldung: string;
    beispiel: string;
    formatieren: (eingabe: string) => string;
    fehler: (eingabe: string) => string | null;
  };
}

export const LAND_DE: Land = {
  kilometergeld: kilometergeldDE,
  inland: "DE",
  firmenPlz: {
    // UPU, Germany, „Postcode type and position“: fünf Ziffern.
    // https://www.upu.int/UPU/media/upu/PostalEntitiesFiles/addressingUnit/deuEn.pdf
    muster: /^(\d{5})?$/,
    meldung: "PLZ hat fünf Ziffern",
  },
  eigeneUstId: {
    // BMF, UID-Konstruktionsregeln, November 2020, Abschnitt DE: neun Ziffern nach dem Länderkennzeichen.
    // https://www.bmf.gv.at/dam/jcr:d6794f8f-d321-43df-9840-1a841f9bf5dc/BMF_UID_Konstruktionsregeln_Stand_November%202020.pdf
    muster: /^DE\d{9}$/,
    meldung: "USt-IdNr. hat die Form DE123456789",
    beispiel: "DE123456789",
    formatieren: formatiereUstId,
    fehler: eigeneUstIdFehler,
  },
};

/** Wo ein Kunde im Inland sitzt, für Meldungen: „in Deutschland“, sonst „im Inland (Österreich)“ */
export function sitzImInland(inland: string): string {
  return inland === LAND_DE.inland ? "in Deutschland" : `im Inland (${landName(inland)})`;
}
