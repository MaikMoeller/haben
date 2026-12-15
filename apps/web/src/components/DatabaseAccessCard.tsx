import type { getDatabaseAccessInfo } from "../server/functions/integrity.ts";
import { Icon } from "./Icon.tsx";
import { NewTabLink } from "./NewTabLink.tsx";

type Access = Awaited<ReturnType<typeof getDatabaseAccessInfo>>;

const DOCS = "https://haben.app/installation-konfiguration.html#getrennte-datenbankrollen";

/**
 * Tatsächliche Rechte der laufenden Datenbankverbindung, unabhängig von den Startvariablen. Getrennte Rollen sind ein
 * leiser Stand, weitergehende Rechte ein Warnhinweis mit der Anleitung als Aktion (DESIGN.md, Status in Karten, #2116).
 */
export function DatabaseAccessCard({ access }: { access: Access }) {
  return (
    <section className="card" aria-labelledby="database-access-heading">
      <h2 id="database-access-heading">Datenbankzugriff</h2>
      {!access.restricted && (
        <div className="banner banner-aktion" role="status">
          <Icon name="alert" />
          <span>Verbindung mit weitergehenden Rechten: Appbetrieb und Migrationen sind nicht getrennt.</span>
          <NewTabLink className="btn btn-sm" href={DOCS}>
            Anleitung
          </NewTabLink>
        </div>
      )}
      <dl className="small" style={{ margin: 0, display: "grid", gridTemplateColumns: "max-content minmax(0, 1fr)", gap: "4px 16px" }}>
        <dt className="muted">Aktuelle Rolle</dt>
        <dd style={{ margin: 0, overflowWrap: "anywhere" }}>
          <code>{access.role}</code>
        </dd>
        <dt className="muted">Anmelderolle</dt>
        <dd style={{ margin: 0, overflowWrap: "anywhere" }}>
          <code>{access.loginRole}</code>
        </dd>
      </dl>
      {access.restricted ? (
        <p className="small muted" style={{ margin: 0 }}>
          Appbetrieb mit eingeschränkten Rechten. Migrationen laufen über eine getrennte Verbindung.
        </p>
      ) : (
        <ul className="small" style={{ margin: 0, paddingLeft: 20, overflowWrap: "anywhere" }}>
          {access.problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
