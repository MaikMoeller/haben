import { formatEuro, keepLayout, LINE_DESCRIPTION_MAX, priceBundles } from "@haben/core";
import { useId } from "react";
import { MAX_AUSGANGSPOSITIONEN } from "../lib/invoice.ts";
import type { ActionMenuItem } from "./MoreActionsMenu.tsx";

// Gliederung einer Position (#2084): Überschrift davor, Zwischensumme danach, Preis ausgeblendet. Beträge und Steuer
// bleiben gleich; die E-Rechnung bündelt Positionen ohne Preis zu einer Pauschale (paketpositionen.ts in packages/dokumente).

/** Gliederung im Eingabestand einer Position, in Rechnung, Angebot und wiederkehrender Rechnung gleich */
export interface LineLayoutState {
  /** null = keine Überschrift, "" = Feld offen und noch leer */
  heading: string | null;
  subtotalAfter: boolean;
  hidePrice: boolean;
}

const DUPLIZIEREN_GRENZE_ID = "duplizieren-positionsgrenze";

export function DuplizierenGrenze({ anzahl }: { anzahl: number }) {
  if (anzahl < MAX_AUSGANGSPOSITIONEN) return null;
  return (
    <p id={DUPLIZIEREN_GRENZE_ID} className="small muted">
      Höchstens {MAX_AUSGANGSPOSITIONEN} Positionen.
    </p>
  );
}

export function duplizierenAktion(anzahl: number, onSelect: () => void): ActionMenuItem {
  const disabled = anzahl >= MAX_AUSGANGSPOSITIONEN;
  return {
    key: "duplizieren",
    label: "Duplizieren",
    disabled,
    beschreibung: disabled ? DUPLIZIEREN_GRENZE_ID : undefined,
    onSelect,
  };
}

/** Punkte im Menü `⋯` der Position; jeder schaltet um und nennt, was er tut */
export function lineLayoutActions(line: LineLayoutState, change: (patch: Partial<LineLayoutState>) => void): ActionMenuItem[] {
  return [
    {
      key: "ueberschrift",
      label: line.heading === null ? "Überschrift davor" : "Überschrift entfernen",
      onSelect: () => change({ heading: line.heading === null ? "" : null }),
    },
    {
      key: "zwischensumme",
      label: line.subtotalAfter ? "Zwischensumme entfernen" : "Zwischensumme danach",
      onSelect: () => change({ subtotalAfter: !line.subtotalAfter }),
    },
    {
      key: "preis",
      label: line.hidePrice ? "Preis zeigen" : "Preis ausblenden",
      onSelect: () => change({ hidePrice: !line.hidePrice }),
    },
  ];
}

/** Überschrift über der Position: eigenes Feld, solange sie gesetzt ist; leer gelassen steht keine auf dem Blatt */
export function LineHeading({ nummer, value, onChange }: { nummer: string; value: string; onChange: (heading: string) => void }) {
  return (
    <input
      className="line-heading"
      aria-label={`Überschrift über Position ${nummer}`}
      placeholder="Überschrift, z. B. „Paket“"
      value={value}
      maxLength={LINE_DESCRIPTION_MAX}
      autoComplete="off"
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** Zwischensumme nach der Position, wie sie auf dem Blatt steht: Beträge seit der vorigen; „–“, solange eine Position unvollständig ist */
export function LineSubtotal({ amount }: { amount: number | null }) {
  return (
    <div className="line-subtotal">
      <span>Zwischensumme</span>
      <span className="num">{amount === null || Number.isNaN(amount) ? "–" : formatEuro(amount)}</span>
    </div>
  );
}

/** Was aloneInBundle von einer Position im Editor braucht */
interface BundleInput {
  taxRate: number;
  unitPrice: number;
  hidePrice: boolean;
  heading?: string;
  subtotalAfter?: boolean;
  /** Unvollständige Positionen fallen beim Speichern weg (keepLayout) */
  valid: boolean;
}

/** Indizes der Positionen, die in der E-Rechnung allein in ihrer Pauschale stehen; dort steht ihr Betrag */
export function aloneInBundle(lines: readonly BundleInput[]): Set<number> {
  // Wie beim Speichern: ohne unvollständige Positionen, deren Überschrift und Zwischensumme gehen weiter
  const kept = keepLayout(
    lines.map((line, index) => ({ ...line, index })),
    (line) => line.valid,
  );
  const bundles = priceBundles(kept, (line) => line.hidePrice);
  return new Set(bundles.filter((bundle) => bundle.lines.length === 1).map((bundle) => kept[bundle.lines[0]!]!.index));
}

/**
 * Hinweis an einer Position mit ausgeblendetem Preis. In der E-Rechnung einer Rechnung steht sie in einer Pauschale
 * (priceBundles in packages/core); steht sie dort allein, nennt die Pauschale ihren Betrag
 */
export function LineHiddenPrice({ quote, alone }: { quote: boolean; alone: boolean }) {
  const xml = alone
    ? "Die E-Rechnung (XML) nennt ihren Betrag: Ihre Pauschale (bis zur nächsten Überschrift oder Zwischensumme, je Steuersatz) hat nur sie."
    : "Die E-Rechnung (XML) nennt nur die Pauschale der Positionen ohne Preis bis zur nächsten Überschrift oder Zwischensumme, je Steuersatz.";
  return <p className="line-note small muted">{quote ? "Preis ausgeblendet." : `Preis ausgeblendet. ${xml}`}</p>;
}

/**
 * Schalter „gegliedert nummerieren“ (#2259), je Beleg; nur sichtbar, solange es eine Überschrift gibt. Aus bleibt es bei
 * 1, 2, 3, damit Belege, die Überschriften nur zur Gliederung nutzen, ihre Nummern behalten.
 */
export function GroupedNumberingField({ lines, checked, onChange }: { lines: readonly LineLayoutState[]; checked: boolean; onChange: (on: boolean) => void }) {
  const hintId = useId();
  if (!lines.some((line) => line.heading?.trim())) return null;
  return (
    <div className="checkbox-hinted">
      <label className="checkbox">
        <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} aria-describedby={hintId} />
        Positionen nach Überschriften nummerieren (1, 2.1, 2.2)
      </label>
      <span id={hintId} className="field-hint">
        Eine Überschrift beginnt eine Gruppe, ihre Zwischensumme schließt sie ab. Ohne Zwischensumme reicht die Gruppe bis zur nächsten Überschrift.
      </span>
    </div>
  );
}
