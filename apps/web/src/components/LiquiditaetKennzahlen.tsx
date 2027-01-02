import { anzahlBekannterKonten, formatEuro, mindestbestandHinweisTexte, vorschauKennzahlen, type Vorschau } from "@haben/core";
import type { Kontostaende } from "../server/modules/liquiditaet/index.ts";
import { KennzahlKarte } from "./KennzahlKarte.tsx";

/*
 * Kennzahlen der Liquiditätsvorschau (#1381) und der Hinweis auf den Mindestbestand. Mit einem Szenario (#2539) steht sein
 * Wert unter dem ohne Szenario, damit beide nebeneinander zu lesen sind.
 */

function ImSzenario({ cent, detail }: { cent: number; detail: string }) {
  return (
    <div className="small liq-im-szenario">
      Im Szenario <strong className={cent < 0 ? "betrag-negativ" : undefined}>{formatEuro(cent)}</strong> <span className="muted">{detail}</span>
    </div>
  );
}

export function LiquiditaetKennzahlen({ vorschau, szenario, konten }: { vorschau: Vorschau; szenario: Vorschau | null; konten: Kontostaende }) {
  const kennzahlen = vorschauKennzahlen(vorschau, szenario, { kontenAnzahl: anzahlBekannterKonten(konten.konten), ruecklage: konten.ruecklage });
  return (
    <div className="grid-4 liq-kennzahlen">
      {kennzahlen.map((k) => (
        <KennzahlKarte key={k.label} label={k.label} cent={k.wert} detail={k.detail}>
          {k.szenario && <ImSzenario cent={k.szenario.wert} detail={k.szenario.detail} />}
        </KennzahlKarte>
      ))}
    </div>
  );
}

/** Erster Tag im Horizont unter dem Mindestbestand (#1381), ohne und mit Szenario; nichts, solange der Stand darüber bleibt */
export function MindestbestandHinweis({ vorschau, szenario, mindestbestand }: { vorschau: Vorschau; szenario: Vorschau | null; mindestbestand: number }) {
  const texte = mindestbestandHinweisTexte(vorschau, szenario, mindestbestand);
  if (texte.length === 0) return null;
  return (
    <div className="banner" role="note">
      {texte.map((text) => (
        <div key={text}>{text}</div>
      ))}
    </div>
  );
}
