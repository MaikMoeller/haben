import { Link } from "@tanstack/react-router";
import { type ListenZeitraum, zeitraumGesetzt } from "../lib/listen-zeitraum.ts";

type Liste = "/angebote" | "/auftragsbestaetigungen" | "/lieferscheine";

/**
 * Die Stände von Angeboten, Auftragsbestätigungen oder Lieferscheinen als Chips. Den gewählten markiert der Link
 * nach der neuen Adresse, auch während der Server noch lädt; `seite` fehlt im Ziel ganz, damit er es auch ab Seite 2 tut.
 */
export function StandChips<S extends string>({ liste, namen }: { liste: Liste; namen: Record<S, string> }) {
  return (
    <nav aria-label="Filter" className="chip-row">
      {[undefined, ...(Object.keys(namen) as S[])].map((stand) => (
        <Link
          key={stand ?? "alle"}
          to={liste}
          search={({ seite: _, ...prev }: { seite?: number }) => ({ ...prev, status: stand }) as never}
          activeOptions={{ explicitUndefined: true }}
          className="chip"
        >
          {stand ? namen[stand] : "Alle"}
        </Link>
      ))}
    </nav>
  );
}

/** Statt der Liste, wenn die Filter nichts übrig lassen: wonach gefiltert ist und der Weg zurück; `keine` etwa „Kein Angebot“ */
export function KeineTreffer({
  liste,
  keine,
  query,
  stand,
  zeitraum,
  onReset,
}: {
  liste: Liste;
  keine: string;
  query: string | undefined;
  stand: string | undefined;
  zeitraum: ListenZeitraum;
  onReset: () => void;
}) {
  return (
    <p className="muted" style={{ margin: 0 }}>
      {keine}
      {query?.trim() && ` passt zu „${query}“`}
      {zeitraumGesetzt(zeitraum) && " in diesem Zeitraum"}
      {stand && ` unter „${stand}“`}.{" "}
      <Link
        to={liste}
        onClick={(event) => {
          if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) onReset();
        }}
      >
        Filter zurücksetzen
      </Link>
    </p>
  );
}

/** Vorherige und nächste Seite unter einer Liste, die der Server in Seiten teilt; Suche und Filter bleiben */
export function Seitenwahl({
  liste,
  label,
  stand: { total, limit, offset },
}: {
  liste: Liste;
  label: string;
  stand: { total: number; limit: number; offset: number };
}) {
  const seite = offset / limit + 1;
  const weiter = offset + limit < total;
  if (offset === 0 && !weiter) return null;
  const zurSeite = (neu: number) => ((prev: object) => ({ ...prev, seite: neu })) as never;
  return (
    <nav className="actions" aria-label={label}>
      {offset > 0 && (
        <Link className="btn" to={liste} search={zurSeite(seite - 1)}>
          Vorherige Seite
        </Link>
      )}
      {weiter && (
        <Link className="btn" to={liste} search={zurSeite(seite + 1)}>
          Nächste Seite
        </Link>
      )}
    </nav>
  );
}
