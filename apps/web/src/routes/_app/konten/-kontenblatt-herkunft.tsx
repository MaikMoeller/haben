import { Link } from "@tanstack/react-router";
import { istPauschale, VorgangLink, vorgangZurHerkunft } from "../../../components/Ledger.tsx";
import { JOURNAL_SOURCE } from "../../../lib/journal-herkunft.ts";
import type { getKontenblatt } from "../../../server/functions/ledger.ts";
import { kalenderjahr } from "@haben/core";

/** Eine Buchungszeile des Kontenblatts mit den Vorgängen hinter ihrer Herkunft (herkunftVerweise) */
export type Zeile = Awaited<ReturnType<typeof getKontenblatt>>["zeilen"][number];

/** Herkunft wie im Journal (vorgangZurHerkunft); Bank, Pauschalen, Kasse und Lohn ohne Vorgang führen auf ihre Seite */
export function SourceLink({ zeile, rolle }: { zeile: Zeile; rolle: string }) {
  const type = zeile.sourceType;
  const label = zeile.reversal ? "Gegenbuchung" : (JOURNAL_SOURCE[type as keyof typeof JOURNAL_SOURCE] ?? type);
  const vorgang = vorgangZurHerkunft(zeile);
  if (vorgang)
    return (
      <VorgangLink vorgang={vorgang} rolle={rolle}>
        {label}
      </VorgangLink>
    );
  if (type === "allocation") return <Link to="/bank">{label}</Link>;
  if (istPauschale(type))
    return (
      <Link to="/pauschalen" search={{ jahr: kalenderjahr(zeile.date) }}>
        {label}
      </Link>
    );
  if (type === "kasse") return <Link to="/kasse">{label}</Link>;
  if (type === "lohn") return <Link to="/lohn">{label}</Link>;
  return <>{label}</>;
}
