import { Link } from "@tanstack/react-router";
import { VorgangLink, vorgangZumBeleg } from "../../components/Ledger.tsx";
import { JOURNAL_SOURCE } from "../../lib/journal-herkunft.ts";
import { siehtSeite } from "../../lib/rollen.ts";
import type { BwaVorgang } from "../../server/modules/auswertungen/index.ts";

/**
 * Wohin ein Vorgang der BWA führt: zur Rechnung oder zum Beleg (vorgangZumBeleg, wie Journal und Bankabgleich, #2270), ein
 * Anteil aus dem Anlagenverzeichnis ohne eigene Buchung zur Anlage bzw. zum gemieteten oder geleasten Fahrzeug (#3085),
 * sonst (Lohn- und Umsatzsteuerzahlungen, gebuchte AfA und Privatnutzung) zur Buchung im Kontenblatt, an ihrem Tag und dort
 * markiert (#1635). Ohne Konto oder ohne Recht auf die Seite nur die Herkunft.
 */
export function BwaVorgangLink({ v, rolle }: { v: BwaVorgang; rolle: string }) {
  if (v.anlage?.ausPlan && v.anlage.fahrzeug) {
    const text = `Fahrzeug ${v.text}`;
    if (!siehtSeite(rolle, `/anlagen/fahrzeuge/${v.anlage.id}`)) return <>{text}</>;
    return (
      <Link to="/anlagen/fahrzeuge/$id" params={{ id: v.anlage.id }}>
        {text}
      </Link>
    );
  }
  if (v.anlage?.ausPlan) {
    const text = `Anlage ${v.text}`;
    if (!siehtSeite(rolle, `/anlagen/${v.anlage.id}`)) return <>{text}</>;
    return (
      <Link to="/anlagen/$id" params={{ id: v.anlage.id }}>
        {text}
      </Link>
    );
  }
  const ziel = vorgangZumBeleg({ invoiceId: v.rechnungId, documentId: v.belegId });
  if (ziel)
    return (
      <VorgangLink vorgang={ziel} rolle={rolle}>
        {ziel.to === "/rechnungen/$id" ? "Rechnung" : "Beleg"} {v.text}
      </VorgangLink>
    );
  const herkunft = JOURNAL_SOURCE[v.sourceType as keyof typeof JOURNAL_SOURCE] ?? v.sourceType;
  if (!v.konto || !siehtSeite(rolle, `/konten/${v.konto}`)) return <>{herkunft}</>;
  return (
    <Link
      to="/konten/$konto"
      params={{ konto: v.konto }}
      // Das Jahr ergibt sich aus dem Tag (Wirtschaftsjahr, #2880)
      search={{ von: v.buchungsdatum, bis: v.buchungsdatum }}
      hash={`buchung-${v.buchungId}`}
    >
      {`${herkunft} · Konto\u00a0${v.konto}`}
    </Link>
  );
}
