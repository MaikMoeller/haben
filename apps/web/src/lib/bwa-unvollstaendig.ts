import type { UnvollstaendigHinweis, Zeitraum } from "@haben/core";

/* Hinweise der BWA auf Unvollständiges (#1635): wohin sie führen, für die Seite und das Werkzeug bwa (#1517) gleich */

export type Ziel =
  | { to: "/bank"; search: { konto: string } }
  | { to: "/belege"; search: { status: "unvollstaendig"; von: string; bis: string } }
  | { to: "/rechnungen"; search: undefined };

/**
 * Wohin der Link eines Hinweises führt: offene Umsätze zählen über alle Konten, also zu allen (ohne `konto` zeigte die Bank das
 * Standardkonto); ein Konto, das zu früh aufhört, zu ihm; Belege zu den offenen des Zeitraums, die der Hinweis zählt (#3400).
 */
export function ziel(h: UnvollstaendigHinweis, zeitraum: Zeitraum): Ziel {
  switch (h.link) {
    case "/bank":
      return { to: "/bank", search: { konto: h.konten?.length === 1 ? h.konten[0]!.id : "alle" } };
    case "/belege":
      return { to: "/belege", search: { status: "unvollstaendig", von: zeitraum.von, bis: zeitraum.bis } };
    case "/rechnungen":
      return { to: "/rechnungen", search: undefined };
  }
}
