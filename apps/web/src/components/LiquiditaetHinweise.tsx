import { Link } from "@tanstack/react-router";
import { formatDate } from "../lib/format.ts";
import { siehtSeite } from "../lib/rollen.ts";
import type { Kontostaende } from "../server/modules/liquiditaet/index.ts";

/**
 * Was den Startwert unsicher macht (fehlende oder alte Kontostände, Dienstleister ohne Anfangsbestand, noch nicht zugeordnete Umsätze) und was in der Vorschau
 * fehlt (`weitere`, etwa ein Darlehen ohne zugeordnete Rate oder der Lohn eines Teilmonats)
 */
export function LiquiditaetHinweise({ konten, weitere, rolle }: { konten: Kontostaende; weitere: string[]; rolle: string }) {
  const ohne = konten.konten.filter((k) => k.stand === null);
  const alt = konten.konten.filter((k) => k.alt && k.datum);
  const offen = konten.konten.reduce((s, k) => s + k.offeneUmsaetze, 0);
  const hinweise = [
    // Eine Rücklage zählt nie zum Startwert, ohne Stand fehlt sie in der Kennzahl Rücklage
    ...ohne.map((k) => `Für ${k.name} kennt Haben keinen Kontostand; er fehlt ${k.zweck === "ruecklage" ? "in der Rücklage" : "im Startwert"}.`),
    ...alt.map((k) => `Der Kontostand von ${k.name} ist vom ${formatDate(k.datum!)}.`),
    // Ohne Anfangsbestand fehlt, was vor dem ersten Umsatz schon beim Dienstleister lag (#2503)
    ...konten.konten
      .filter((k) => k.seit)
      .map(
        (k) => `Für ${k.name} zählt nur die Summe der Umsätze seit ${formatDate(k.seit!)}; den Anfangsbestand trägst du unter Bank bei „Name und Zweck“ ein.`,
      ),
    ...(offen > 0
      ? [`${offen} ${offen === 1 ? "Umsatz ist" : "Umsätze sind"} noch nicht zugeordnet; die Rechnung oder der Beleg dazu kann hier noch als offen zählen.`]
      : []),
    ...weitere,
  ];
  if (hinweise.length === 0) return null;
  return (
    <div className="banner banner-info" role="note">
      {hinweise.length === 1 ? (
        hinweise[0]
      ) : (
        <ul className="liq-hinweise">
          {hinweise.map((h) => (
            <li key={h}>{h}</li>
          ))}
        </ul>
      )}
      {siehtSeite(rolle, "/bank") && (
        <>
          {" "}
          {/* Die offenen Umsätze zählen über alle Konten; ohne `konto` zeigte die Bank das Standardkonto */}
          <Link to="/bank" search={offen > 0 ? { konto: "alle" } : undefined}>
            Zur Bank
          </Link>
        </>
      )}
    </div>
  );
}
