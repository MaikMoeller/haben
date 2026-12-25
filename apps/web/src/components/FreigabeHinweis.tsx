import { Link } from "@tanstack/react-router";
import { freigabeWeg } from "../lib/freigabe.ts";

/** Über der Rechnungsliste (#2638): der Weg zur gemeinsamen Freigabe, als Hinweis erst, wenn mehrere Entwürfe warten */
export function FreigabeHinweis({ rechnungen }: { rechnungen: Parameters<typeof freigabeWeg>[0] }) {
  const weg = freigabeWeg(rechnungen);
  if (weg === null) return null;
  if (weg === "link") {
    return (
      <p className="small muted" style={{ margin: 0 }}>
        Rechnungen aus einem Fremdsystem: <Link to="/rechnungen/freigeben">Entwürfe und E-Mails gemeinsam freigeben</Link>
      </p>
    );
  }
  return (
    <div className="banner banner-info">
      <span>
        {weg} Entwürfe aus einem Fremdsystem warten. <Link to="/rechnungen/freigeben">Gemeinsam prüfen und festschreiben</Link>
      </span>
    </div>
  );
}
