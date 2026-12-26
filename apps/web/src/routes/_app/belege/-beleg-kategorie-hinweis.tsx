import { nurEineKategorie, positionsText } from "@haben/core";
import { KATEGORIE_BEISPIEL } from "../../../components/KategorieGruppen.ts";
import { formatDate } from "../../../lib/format.ts";
import { vorgabe } from "./-beleg-davon-privat.tsx";
import { istAnteil, type PositionState } from "./-beleg-positionen.ts";
import { ohneKostenstelle } from "./-beleg-positionen-zellen.tsx";
import type { Detail } from "./-beleg-vorschau.tsx";
import type { DocumentFormState } from "./-beleg-zustand.ts";

const EINE_KATEGORIE = {
  ig_erwerb: "Mit innergemeinschaftlichem Erwerb bucht Haben alle Positionen auf eine Kategorie. Mehrere gehen noch nicht.",
  fremdwaehrung: "Mit Fremdwährung bucht Haben alle Positionen auf eine Kategorie. Mehrere gehen noch nicht.",
  abrechnung: "Die Differenz einer Abrechnung bucht Haben auf eine Kategorie. Für jede weitere gehört ein eigener Beleg.",
};

/** Warum der Beleg nur auf eine Kategorie bucht, als Satz neben „Position hinzufügen“; null, wenn mehrere gehen */
export function eineKategorieText(f: DocumentFormState): string | null {
  const grund = nurEineKategorie({ fremd: f.foreign, reverseCharge: f.reverseCharge, abrechnung: Boolean(f.abrechnung) });
  return grund && EINE_KATEGORIE[grund];
}

/** Was sich an einer Position mit der Wahl ihrer Kategorie ändert */
export const kategorieGewaehlt = (data: Detail, p: PositionState, category: PositionState["category"], ownAccountId = ""): Partial<PositionState> => ({
  category,
  ownAccountId,
  // Einfuhrumsatzsteuer ist kein Aufwand, eine Entnahme keiner des Betriebs: ohne Kostenstelle (#313)
  ...(ohneKostenstelle(category) ? { kost1Id: "", kost2Id: "" } : {}),
  // Eine neu gewählte Kategorie mit Vorgabe der Firmendaten schlägt den Privatanteil vor (#2274), still gesetzt wird er nicht
  vorschlag: category !== p.category ? vorgabe(data, category) !== null : p.vorschlag,
});

const kategorieName = (data: Detail, category: string) => data.categories.find((c) => c.value === category)?.label ?? category;

/** Kategorie aus früheren Positionen mit derselben Beschreibung (#3636); keine, wo Haben nur mit einer Kategorie bucht */
function positionsvorschlag(f: DocumentFormState, data: Detail, p: PositionState) {
  const text = positionsText(p.description);
  // hasOwn: „Constructor“ träfe sonst die geerbte Eigenschaft jedes Objekts
  return istAnteil(p) || eineKategorieText(f) || !Object.hasOwn(data.positionHints, text) ? undefined : data.positionHints[text];
}

/**
 * Wie Belege des Lieferanten bisher gebucht wurden (#295), über den Positionen; ohne solche ein Beispiel zur Wahl. „Übernehmen“ setzt die Kategorie in jede
 * Position ohne Kategorie, außer sie hat einen eigenen Vorschlag (PositionsHinweis).
 */
export function KategorieHinweis({ f, data }: { f: DocumentFormState; data: Detail }) {
  const hint = data.categoryHint;
  if (f.readOnly) return null;
  const ohne = f.positionen.filter((p) => !istAnteil(p) && p.category === "");
  // Ohne frühere Belege des Lieferanten ein Beispiel, solange eine Position noch keine Kategorie hat (#1253)
  if (!hint) return ohne.length > 0 ? <p className="small muted">{KATEGORIE_BEISPIEL}</p> : null;
  const ohneEigenen = ohne.filter((p) => !positionsvorschlag(f, data, p));
  const jeder = hint.count === hint.total;
  return (
    <p className="small muted">
      Bisher {jeder ? `${hint.count}×` : `${hint.count} von ${hint.total} Belegen`} als {kategorieName(data, hint.category)} gebucht, zuletzt am{" "}
      {formatDate(hint.last)}
      {jeder && !hint.unique && ", teils zusammen mit anderen Kategorien"}
      {ohneEigenen.length > 0 && (
        <>
          {", "}
          <button
            type="button"
            className="link-button"
            onClick={() => {
              for (const p of ohneEigenen) f.updatePosition(p.key, kategorieGewaehlt(data, p, hint.category));
            }}
          >
            für Positionen ohne Kategorie übernehmen
          </button>
        </>
      )}
      .
    </p>
  );
}

/** Unter einer Position: wie oft ihre Beschreibung bei diesem Lieferanten bisher so gebucht wurde (#3636) */
export function PositionsHinweis({ f, data, p, nummer }: { f: DocumentFormState; data: Detail; p: PositionState; nummer: number }) {
  const hint = f.readOnly ? undefined : positionsvorschlag(f, data, p);
  if (!hint) return null;
  return (
    <p className="small muted position-herkunft">
      Gleiche Beschreibung bisher {hint.count === hint.total ? `${hint.count}×` : `in ${hint.count} von ${hint.total} Positionen`} als{" "}
      {kategorieName(data, hint.category)} gebucht, zuletzt am {formatDate(hint.last)}
      {hint.category !== p.category && (
        <>
          {", "}
          <button
            type="button"
            className="link-button"
            aria-label={`übernehmen für Position ${nummer}`}
            onClick={() => f.updatePosition(p.key, kategorieGewaehlt(data, p, hint.category))}
          >
            übernehmen
          </button>
        </>
      )}
      .
    </p>
  );
}
