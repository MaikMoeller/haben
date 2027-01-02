import { einzelnUebernommen, planZeileSchluessel, VON_HAND_AUSGENOMMEN } from "./bwa-plan-ansicht.ts";
import { planJahreswert, verteilePlan, type PlanKostenart } from "./bwa-plan.ts";
import type { PlanZeile } from "./bwa-plan-zeilen.ts";
import type { Zeitraum } from "./bwa-zeitraum.ts";
import type { BasisPoints, Cents } from "./money.ts";

/*
 * Bearbeiten eines gespeicherten Plans (#1611, PR 6). Die Hand-Semantik bleibt in bwa-plan-zeilen.ts: Eine Handzeile
 * ersetzt je Kostenart nur ihre nicht-leeren Monate. Diese Datei verändert keine gespeicherten Daten selbst.
 */

export interface PlanBearbeitungsStand {
  basis: Zeitraum;
  verteilung: "saisonal" | "gleichmaessig";
  regler: BasisPoints;
  reglerJeKostenart: Partial<Record<PlanKostenart, BasisPoints>>;
  zeilen: PlanZeile[];
}

/** Setzt einen Monatswert von Hand; null nimmt ihn zurück zur Vorbelegung. */
export function planHandMonat(
  zeilen: readonly PlanZeile[],
  kostenart: PlanKostenart,
  monate: readonly string[],
  index: number,
  betrag: Cents | null,
): PlanZeile[] {
  if (!Number.isInteger(index) || index < 0 || index >= monate.length) throw new Error("Monat liegt nicht im Wirtschaftsjahr.");
  const hand = zeilen.find((z) => z.kostenart === kostenart && z.herkunft === "hand");
  if (!hand && betrag === null) return [...zeilen];
  const bisher = hand?.betraege[index] ?? null;
  if (hand && bisher === betrag) return [...zeilen];
  const betraege = monate.map((_, i) => (i === index ? betrag : (hand?.betraege[i] ?? null)));
  const neu: PlanZeile = {
    kostenart,
    herkunft: "hand",
    herkunftId: null,
    bezeichnung: hand?.bezeichnung ?? "",
    basis: null,
    betraege,
    ausgenommen: hand?.ausgenommen ?? null,
    ...(hand && "steuersatz" in hand ? { steuersatz: hand.steuersatz } : {}),
  };
  if (betraege.every((wert) => wert === null)) return zeilen.filter((z) => z !== hand);
  return hand ? zeilen.map((z) => (z === hand ? neu : z)) : [...zeilen, neu];
}

/** Ob eine Zeile der geschätzte Rest ist, für den „gleichmäßig“ gilt; Einmaliges, Betriebs- und Periodenfremdes bleibt saisonal. */
const istRest = (z: PlanZeile): boolean =>
  z.herkunft === "vorjahr" &&
  z.herkunftId === null &&
  z.bezeichnung === "" &&
  !["neutralAufwand", "neutralErtrag"].includes(z.kostenart) &&
  (z.ausgenommen === null || z.ausgenommen === VON_HAND_AUSGENOMMEN);

const summe = (werte: readonly Cents[]): Cents => werte.reduce<Cents>((s, w) => s + w, 0);

/** Rechnet eine automatisch vorbelegte Zeile mit dem Regler ihrer Kostenart neu. Feste und Handwerte bleiben unverändert. */
function mitNeuemRegler(z: PlanZeile, verteilung: PlanBearbeitungsStand["verteilung"], regler: BasisPoints): PlanZeile {
  if (z.herkunft === "hand" || z.basis === null) return z;
  const basis = z.basis;
  const jahreswert = planJahreswert(summe(basis), regler);
  const verteilungsbasis = istRest(z) && verteilung === "gleichmaessig" ? basis.map(() => 0) : basis;
  return { ...z, betraege: verteilePlan(jahreswert, verteilungsbasis) };
}

/** Setzt den Regler genau einer Kostenart und rechnet nur deren automatische Zeilen neu. */
export function planMitRegler(stand: PlanBearbeitungsStand, kostenart: PlanKostenart, regler: BasisPoints): PlanBearbeitungsStand {
  return {
    ...stand,
    reglerJeKostenart: { ...stand.reglerJeKostenart, [kostenart]: regler },
    zeilen: stand.zeilen.map((z) => (z.kostenart === kostenart ? mitNeuemRegler(z, stand.verteilung, regler) : z)),
  };
}

/** Ob an einer Zeile eine bewusste Entscheidung hängt, die eine neue Vorbelegung nicht verwischen darf. */
const manuellEntschieden = (z: PlanZeile): boolean =>
  z.herkunft === "hand" || z.ausgenommen !== null || einzelnUebernommen(z) || (z.steuersatz !== null && z.steuersatz !== undefined);

/**
 * Verbindet den gespeicherten Plan mit einer frisch berechneten Vorbelegung. Automatische Werte dürfen wechseln;
 * Handzeilen, Ausnahmen, einzeln Übernommenes und ausdrücklich gewählte Steuersätze bleiben erhalten.
 */
export function planNeuVorbelegen(stand: PlanBearbeitungsStand, frischeZeilen: readonly PlanZeile[], basis: Zeitraum): PlanBearbeitungsStand {
  const frisch = new Map(frischeZeilen.map((z) => [planZeileSchluessel(z), z]));
  const alteSchluessel = new Set(stand.zeilen.map(planZeileSchluessel));
  const vorhanden = stand.zeilen.flatMap((alt): PlanZeile[] => {
    if (alt.herkunft === "hand") return [alt];
    const neu = frisch.get(planZeileSchluessel(alt));
    if (!neu) return manuellEntschieden(alt) ? [alt] : [];
    const ausgenommen = alt.ausgenommen !== null ? alt.ausgenommen : einzelnUebernommen(alt) ? null : neu.ausgenommen;
    return [
      {
        ...neu,
        bezeichnung: manuellEntschieden(alt) ? alt.bezeichnung : neu.bezeichnung,
        ausgenommen,
        steuersatz: alt.steuersatz !== undefined ? alt.steuersatz : neu.steuersatz,
      },
    ];
  });
  const hinzu = frischeZeilen.filter((z) => !alteSchluessel.has(planZeileSchluessel(z)));
  return { ...stand, basis, zeilen: [...vorhanden, ...hinzu] };
}

const gleicheMonate = (a: readonly (Cents | null)[] | null, b: readonly (Cents | null)[] | null): boolean =>
  a === null || b === null ? a === b : a.length === b.length && a.every((wert, i) => wert === b[i]);

/**
 * Ob sich eine Quelle seit dem Speichern geändert hat. Verglichen werden Herkunft, Name und unveränderte Basisbeträge;
 * Regler-Ergebnisse, Hand-Monate, Steuersätze und bewusste Übernahmeentscheidungen lösen keinen Quellenhinweis aus.
 */
export function planQuellenGeaendert(stand: PlanBearbeitungsStand, frischeZeilen: readonly PlanZeile[], basis: Zeitraum | null): boolean {
  if (!basis || stand.basis.von !== basis.von || stand.basis.bis !== basis.bis) return true;
  const alt = new Map(stand.zeilen.filter((z) => z.herkunft !== "hand").map((z) => [planZeileSchluessel(z), z]));
  const neu = new Map(frischeZeilen.map((z) => [planZeileSchluessel(z), z]));
  if (alt.size !== neu.size) return true;
  for (const [schluessel, vorher] of alt) {
    const nachher = neu.get(schluessel);
    if (!nachher || vorher.bezeichnung !== nachher.bezeichnung || !gleicheMonate(vorher.basis, nachher.basis)) return true;
    // Bei feststehenden Verträgen ist der Betrag selbst die Quelle; bei Schätzwerten steht die Änderung im Regler.
    if (vorher.basis === null && nachher.basis === null && !gleicheMonate(vorher.betraege, nachher.betraege)) return true;
    const entschieden = vorher.ausgenommen === VON_HAND_AUSGENOMMEN || (vorher.ausgenommen === null && einzelnUebernommen(vorher));
    if (!entschieden && vorher.ausgenommen !== nachher.ausgenommen) return true;
  }
  return false;
}

export interface PlanMonatDiff {
  monat: string;
  vorher: Cents | null;
  nachher: Cents | null;
}

export interface PlanZeileDiff {
  schluessel: string;
  art: "neu" | "geaendert" | "entfaellt";
  vorher: PlanZeile | null;
  nachher: PlanZeile | null;
  monate: PlanMonatDiff[];
}

export interface PlanDiff {
  basisGeaendert: boolean;
  zeilen: PlanZeileDiff[];
}

/** Alle gespeicherten Felder einer Zeile für Vergleiche; undefined und null bedeuten bei optionalen Feldern dasselbe. */
const inhalt = (z: PlanZeile): string =>
  JSON.stringify([z.kostenart, z.herkunft, z.herkunftId, z.bezeichnung, z.basis, z.betraege, z.ausgenommen, z.steuersatz ?? null]);

/** Vergleicht zwei Planstände einschließlich Header und Zeilen, unabhängig von der Reihenfolge der Regler-Schlüssel. */
export function planEingabeGleich(a: PlanBearbeitungsStand, b: PlanBearbeitungsStand): boolean {
  const kanonisch = (stand: PlanBearbeitungsStand) =>
    JSON.stringify({
      basis: [stand.basis.von, stand.basis.bis],
      verteilung: stand.verteilung,
      regler: stand.regler,
      reglerJeKostenart: Object.entries(stand.reglerJeKostenart).sort(([x], [y]) => x.localeCompare(y)),
      zeilen: stand.zeilen.map((z) => [planZeileSchluessel(z), inhalt(z)] as const).sort(([x], [y]) => x.localeCompare(y)),
    });
  return kanonisch(a) === kanonisch(b);
}

/** Sichtbarer Unterschied zwischen gespeichertem Plan und Vorschau, je Zeile und Monat. */
export function planDiff(vorher: PlanBearbeitungsStand, nachher: PlanBearbeitungsStand, monate: readonly string[]): PlanDiff {
  const alt = new Map(vorher.zeilen.map((z) => [planZeileSchluessel(z), z]));
  const neu = new Map(nachher.zeilen.map((z) => [planZeileSchluessel(z), z]));
  const alteSchluessel = new Set(alt.keys());
  const schluessel = [...alt.keys(), ...[...neu.keys()].filter((key) => !alteSchluessel.has(key))];
  return {
    basisGeaendert: vorher.basis.von !== nachher.basis.von || vorher.basis.bis !== nachher.basis.bis,
    zeilen: schluessel.flatMap((key): PlanZeileDiff[] => {
      const vorherZeile = alt.get(key) ?? null;
      const nachherZeile = neu.get(key) ?? null;
      const art = !vorherZeile ? "neu" : !nachherZeile ? "entfaellt" : "geaendert";
      if (vorherZeile && nachherZeile && inhalt(vorherZeile) === inhalt(nachherZeile)) return [];
      const monatsdiff = monate.flatMap((monat, i) => {
        const vorherWert = vorherZeile?.betraege[i] ?? null;
        const nachherWert = nachherZeile?.betraege[i] ?? null;
        return vorherWert === nachherWert ? [] : [{ monat, vorher: vorherWert, nachher: nachherWert }];
      });
      return [{ schluessel: key, art, vorher: vorherZeile, nachher: nachherZeile, monate: monatsdiff }];
    }),
  };
}
