import { unvollstaendigText, type UnvollstaendigHinweis, type Zeitraum } from "@haben/core";
import { Link } from "@tanstack/react-router";
import { siehtSeite } from "../lib/rollen.ts";
import { Icon } from "./Icon.tsx";

const ZIEL = { "/bank": "Zur Bank", "/belege": "Zu den Belegen", "/rechnungen": "Zu den Rechnungen" } as const;

export type Ziel =
  | { to: "/bank"; search: { konto: string } }
  | { to: "/belege"; search: { status: "unvollstaendig"; von: string; bis: string } }
  | { to: "/rechnungen"; search: undefined };

/**
 * Wohin der Link eines Hinweises führt: offene Umsätze zählen über alle Konten, also zu allen (ohne `konto` zeigte die Bank nur
 * das erste); ein Konto, das zu früh aufhört, zu ihm; Belege zu den offenen des Zeitraums, die der Hinweis zählt (#3400).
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

/**
 * Die Links im gebündelten Hinweis: je Ziel nur einer, am ersten Hinweis dorthin. Zeigen mehrere auf die Bank, führt er zu
 * allen Konten. null: kein Link an diesem Hinweis.
 */
export function zieleImBuendel(hinweise: readonly UnvollstaendigHinweis[], zeitraum: Zeitraum): (Ziel | null)[] {
  const zurBank = hinweise.filter((h) => h.link === "/bank").length;
  return hinweise.map((h, i) => {
    if (hinweise.findIndex((v) => v.link === h.link) !== i) return null;
    return h.link === "/bank" && zurBank > 1 ? { to: "/bank", search: { konto: "alle" } } : ziel(h, zeitraum);
  });
}

/**
 * Was im Zeitraum der BWA noch fehlt (#1635), wie die Hinweise der Voranmeldung (-zeitraum-hinweise.tsx): Was die Zahlen
 * verfälscht, steht je als eigener Hinweis, was sie nur verfälschen kann, gebündelt in einem. Steht ein Hinweis allein, ist
 * seine eine Aktion ein Knopf rechts (DESIGN.md, Hinweis mit Aktion), im Bündel ein Link im Text. Den Weg sieht nur, wer die
 * Seite öffnen darf; die Steuerberatung etwa sieht die Bank nicht.
 */
export function BwaUnvollstaendig({ hinweise, zeitraum, rolle }: { hinweise: readonly UnvollstaendigHinweis[]; zeitraum: Zeitraum; rolle: string }) {
  const erlaubt = (z: Ziel | null) => (z && siehtSeite(rolle, z.to) ? z : null);
  const einzeln = (h: UnvollstaendigHinweis) => {
    const knopf = erlaubt(ziel(h, zeitraum));
    return (
      <div key={h.art} className={`banner${h.ton === "info" ? " banner-info" : ""}${knopf ? " banner-aktion" : ""}`} role="status">
        <Icon name={h.ton === "info" ? "info" : "alert"} />
        <span>{unvollstaendigText(h, zeitraum)}</span>
        {knopf && (
          <Link to={knopf.to} search={knopf.search} className="btn btn-sm">
            {ZIEL[knopf.to]}
          </Link>
        )}
      </div>
    );
  };
  const imBuendel = (h: UnvollstaendigHinweis, z: Ziel | null) => {
    const link = erlaubt(z);
    return (
      <>
        {unvollstaendigText(h, zeitraum)}
        {link && (
          <>
            {" "}
            <Link to={link.to} search={link.search}>
              {ZIEL[link.to]}
            </Link>
          </>
        )}
      </>
    );
  };
  const ruhig = hinweise.filter((h) => h.ton === "info");
  const ruhigZiele = zieleImBuendel(ruhig, zeitraum);
  return (
    <>
      {hinweise.filter((h) => h.ton === "warn").map(einzeln)}
      {ruhig.length === 1 && einzeln(ruhig[0]!)}
      {ruhig.length > 1 && (
        <div className="banner banner-info" role="status">
          <Icon name="info" />
          <ul className="banner-list">
            {ruhig.map((h, i) => (
              <li key={h.art}>{imBuendel(h, ruhigZiele[i] ?? null)}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
