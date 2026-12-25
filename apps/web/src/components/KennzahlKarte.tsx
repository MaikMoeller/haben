import { formatEuro } from "@haben/core";
import type { ReactNode } from "react";

/** Ein Betrag groß in einer Karte, darüber wofür er steht, darunter eine kurze Auskunft; ein negativer in der Farbe für Gefahr */
export function KennzahlKarte({ label, cent, detail, children }: { label: string; cent: number; detail: string; children?: ReactNode }) {
  return (
    <div className="card">
      <div className="kpi-label">{label}</div>
      <div className={cent < 0 ? "kpi-value betrag-negativ" : "kpi-value"}>{formatEuro(cent)}</div>
      <div className="small muted">{detail}</div>
      {children}
    </div>
  );
}
