import { hinweisTexte } from "@haben/core";
import { Link } from "@tanstack/react-router";
import { siehtSeite } from "../lib/rollen.ts";
import type { Kontostaende } from "../server/modules/liquiditaet/index.ts";

/**
 * Was den Startwert unsicher macht (fehlende oder alte Kontostände, Dienstleister ohne Anfangsbestand, noch nicht zugeordnete Umsätze) und was in der Vorschau
 * fehlt (`weitere`, etwa ein Darlehen ohne zugeordnete Rate oder der Lohn eines Teilmonats); die Sätze kommen aus dem Kern
 * (hinweisTexte), den auch der Export nennt
 */
export function LiquiditaetHinweise({ konten, weitere, rolle }: { konten: Kontostaende; weitere: string[]; rolle: string }) {
  const hinweise = hinweisTexte(konten.konten, weitere);
  // Die offenen Umsätze zählen über alle Konten; ohne `konto` zeigte die Bank das Standardkonto
  const offen = konten.konten.reduce((s, k) => s + k.offeneUmsaetze, 0);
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
          <Link to="/bank" search={offen > 0 ? { konto: "alle" } : undefined}>
            Zur Bank
          </Link>
        </>
      )}
    </div>
  );
}
