import { formatDateTime } from "../lib/format.ts";
import { releaseNotesUrl } from "../lib/release-notes.ts";
import type { AppVersionEntry } from "../server/modules/betrieb/index.ts";
import { NewTabLink } from "./NewTabLink.tsx";

/**
 * Protokollierter Verlauf der eingesetzten Haben- und PostgreSQL-Versionen mit Startzeitpunkt und Link zu den
 * Versionshinweisen, als Abschnitt der Karte „Version“ (Einstellungen › Prüfung und Betrieb)
 */
export function VersionsHistory({ versions }: { versions: AppVersionEntry[] }) {
  return (
    <section
      aria-labelledby="versions-heading"
      style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0, borderTop: "1px solid var(--border-color)", paddingTop: 16 }}
    >
      <h3 id="versions-heading" style={{ margin: 0 }}>
        Eingesetzte Versionen
      </h3>
      <p className="small muted" style={{ margin: 0 }}>
        Protokolliert jeden Start mit einer neuen Haben- oder PostgreSQL-Version (auch beim Zurückrollen auf einen älteren Stand) mit Zeitpunkt im
        Änderungsprotokoll.
      </p>
      {versions.length === 0 ? (
        <p className="small muted" style={{ margin: 0 }}>
          Noch kein Versionsstart eingetragen. Beim Start über das Migrationsskript wird die laufende Version automatisch erfasst.
        </p>
      ) : (
        <table className="report-table stack-table" aria-labelledby="versions-heading">
          <thead>
            <tr>
              <th scope="col">Version</th>
              <th scope="col">Seit</th>
              <th scope="col">PostgreSQL</th>
              <th scope="col">Versionshinweise</th>
            </tr>
          </thead>
          <tbody>
            {versions.map((entry) => (
              <tr key={entry.id}>
                <th scope="row" data-label="Version" className="mono" style={{ fontWeight: 600 }}>
                  v{entry.version}
                </th>
                <td data-label="Seit" style={{ fontVariantNumeric: "tabular-nums" }}>
                  <div>{formatDateTime(entry.startedAt)}</div>
                  {entry.note && (
                    <div className="small muted" style={{ marginTop: 4 }}>
                      {entry.note}
                    </div>
                  )}
                </td>
                <td data-label="PostgreSQL" className="mono" style={{ overflowWrap: "anywhere" }}>
                  {entry.postgresVersion}
                </td>
                <td data-label="Versionshinweise">
                  <NewTabLink href={releaseNotesUrl(entry.version)}>Versionshinweise (v{entry.version})</NewTabLink>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
