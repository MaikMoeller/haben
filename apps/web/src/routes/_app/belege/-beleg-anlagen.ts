import { ASSET_KINDS, type AssetKind, type AssetMethod, usesUsefulLife } from "@haben/core";
import { parseUsefulLifeMonths } from "../../../lib/format.ts";
import type { Detail } from "./-beleg-vorschau.tsx";
import { gefuellt, type PositionState } from "./-beleg-positionen.ts";

/*
 * Anlagegüter im Belegformular (#1469): Angaben je Anlage und welche Positionen zu ihr gehören. Eine Position nennt ihre
 * Anlage mit deren Schlüssel; ohne gehört sie zur ersten. Gespeichert wird die Nummer.
 */

type Gespeichert = NonNullable<Detail["document"]["asset"]>;

export interface AnlageAngabe {
  key: number;
  /** Vorhandene Anlage, deren Kosten die Positionen erhöhen (#3938); null = ein neues Anlagegut */
  assetId: string | null;
  name: string;
  kind: AssetKind;
  method: AssetMethod;
  /** Text im Feld „Nutzungsdauer in Jahren“ */
  years: string;
}

/** Anlagen und Positionen des Formulars nach einer Änderung an beiden */
export interface AnlagenStand {
  anlagen: AnlageAngabe[];
  positionen: PositionState[];
}

const ausGespeichert = (asset: Gespeichert | null, key: number): AnlageAngabe => ({
  key,
  assetId: asset?.assetId ?? null,
  name: asset?.name ?? "",
  kind: asset?.kind ?? "edv",
  method: asset?.method ?? "digital",
  years: asset?.usefulLifeMonths ? String(asset.usefulLifeMonths / 12) : "",
});

/**
 * Die gespeicherten Anlagen; ohne eine steht eine leere da, mit dem Vorschlag laut AfA-Tabelle. Beim Laden ist der Schlüssel
 * die gespeicherte Nummer, so passt er zu den Positionen (positionenAusDetail)
 */
export function anlagenAusBeleg(asset: Gespeichert | null, weitere: readonly Gespeichert[] | null): AnlageAngabe[] {
  return [asset, ...(weitere ?? [])].map((a, i) => ausGespeichert(a, i + 1));
}

/** Die Anlage, zu der eine Position gehört */
export const anlageDerPosition = (p: Pick<PositionState, "anlage">, anlagen: readonly AnlageAngabe[]): AnlageAngabe | undefined =>
  anlagen.find((a) => a.key === p.anlage) ?? anlagen[0];

/** Die Positionen einer Anlage, die zählen */
export const positionenDerAnlage = (anlage: AnlageAngabe, anlagen: readonly AnlageAngabe[], positionen: readonly PositionState[]): PositionState[] =>
  gefuellt(positionen).filter((p) => p.category === "anlage" && anlageDerPosition(p, anlagen) === anlage);

/** Ändert Angaben einer Anlage; eine andere Art setzt Abschreibung und Nutzungsdauer auf ihren Vorschlag */
export function anlageAendern(anlagen: readonly AnlageAngabe[], key: number, patch: Partial<Omit<AnlageAngabe, "key">>): AnlageAngabe[] {
  return anlagen.map((a) => {
    if (a.key !== key) return a;
    if (patch.kind === undefined) return { ...a, ...patch };
    const { method, usefulLifeYears } = ASSET_KINDS[patch.kind];
    // Ohne Vorschlag (sonstige Ausstattung, sonstige Transportmittel) bleibt keine Nutzungsdauer der vorigen Art stehen,
    // etwa die sechs Jahre für Pkw, wie im Formular der Anlage (#312)
    const years = method === "linear" ? (usefulLifeYears ? String(usefulLifeYears) : "") : a.years;
    return { ...a, method, years, ...patch };
  });
}

/** „Auf mehrere Anlagegüter aufteilen“: je Position ein Anlagegut mit ihrer Beschreibung, sonst mit den Angaben des ersten */
export function jePositionEineAnlage(anlagen: readonly AnlageAngabe[], positionen: readonly PositionState[]): AnlagenStand {
  const [erste] = anlagen;
  if (!erste) return { anlagen: [...anlagen], positionen: [...positionen] };
  const neu = new Map(
    gefuellt(positionen)
      .filter((p) => p.category === "anlage")
      .map(
        (p, i) =>
          [p.key, { ...anlageWie(erste, p, erste.key + i), ...(i === 0 && erste.name.trim() ? { name: erste.name, assetId: erste.assetId } : {}) }] as const,
      ),
  );
  if (neu.size === 0) return { anlagen: [...anlagen], positionen: [...positionen] };
  return { anlagen: [...neu.values()], positionen: positionen.map((p) => ({ ...p, anlage: neu.get(p.key)?.key ?? p.anlage })) };
}

const anlageWie = (vorlage: AnlageAngabe, p: PositionState, key: number): AnlageAngabe => ({ ...vorlage, key, assetId: null, name: p.description.trim() });

/** Weiteres Anlagegut für eine Position, mit den Angaben ihres bisherigen */
export function neueAnlageFuer(anlagen: readonly AnlageAngabe[], positionen: readonly PositionState[], positionKey: number): AnlagenStand {
  const position = positionen.find((p) => p.key === positionKey);
  const bisher = position && anlageDerPosition(position, anlagen);
  if (!position || !bisher) return { anlagen: [...anlagen], positionen: [...positionen] };
  const neu = anlageWie(bisher, position, Math.max(...anlagen.map((a) => a.key)) + 1);
  return { anlagen: [...anlagen, neu], positionen: positionen.map((p) => (p.key === positionKey ? { ...p, anlage: neu.key } : p)) };
}

/** Entfernt ein Anlagegut; seine Positionen gehören danach zum ersten der übrigen */
export function anlageEntfernen(anlagen: readonly AnlageAngabe[], positionen: readonly PositionState[], key: number): AnlagenStand {
  const uebrig = anlagen.filter((a) => a.key !== key);
  if (uebrig.length === 0) return { anlagen: [...anlagen], positionen: [...positionen] };
  return { anlagen: uebrig, positionen: positionen.map((p) => (p.anlage === key ? { ...p, anlage: uebrig[0]!.key } : p)) };
}

/** Name eines Anlageguts, wo keiner eingetragen ist: die Beschreibung seiner ersten Position */
export const anlagenName = (anlage: AnlageAngabe, eigene: readonly PositionState[]): string => anlage.name.trim() || (eigene[0]?.description.trim() ?? "");

/** Was saveDocument als `asset` und `furtherAssets` bekommt, und je Positionsschlüssel die Nummer ihrer Anlage (nur bei mehreren) */
export function anlagenFuerSpeichern(anlagen: readonly AnlageAngabe[], positionen: readonly PositionState[], lieferant: string) {
  const mehrere = anlagen.length > 1;
  const [asset, ...furtherAssets] = anlagen.map((a) => ({
    name: (mehrere ? anlagenName(a, positionenDerAnlage(a, anlagen, positionen)) : a.name.trim()) || lieferant.trim() || "Anlage",
    kind: a.kind,
    method: a.method,
    usefulLifeMonths: usesUsefulLife(a.method) ? parseUsefulLifeMonths(a.years) : null,
    ...(a.assetId ? { assetId: a.assetId } : {}),
  }));
  const nummern = new Map(
    mehrere ? positionen.filter((p) => p.category === "anlage").map((p) => [p.key, anlagen.indexOf(anlageDerPosition(p, anlagen)!) + 1] as const) : [],
  );
  return { asset: asset!, furtherAssets, nummern };
}
