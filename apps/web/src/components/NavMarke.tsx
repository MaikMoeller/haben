import { Link, useRouteContext } from "@tanstack/react-router";
import { startseite } from "../lib/rollen.ts";
import { useVollerName } from "../lib/use-voller-name.ts";
import { FirmaDropdown } from "./FirmaWechsler.tsx";
import { NavSchriftzug, NavZeichen } from "./Schriftzug.tsx";

/**
 * Marke oben in der Navigation: Zeichen, „Haben“ und darunter der Name der Firma. Gibt es andere Firmen zum Wechseln, ist der
 * Name am ausgeklappten Desktop ein Dropdown (#3918); Zeichen und „Haben“ führen weiter zur Übersicht.
 */
export function NavMarke() {
  const { firma, firmen, firmenportal } = useRouteContext({ from: "/_app" });
  if (firmen.length === 0) return <Marke />;
  return (
    <div className="brand-rahmen">
      <Marke />
      <FirmaDropdown firma={firma} andere={firmen} firmenportal={firmenportal} />
    </div>
  );
}

function Marke() {
  const { firma, zeichen, user } = useRouteContext({ from: "/_app" });
  const { nameRef, voll, anker } = useVollerName();
  return (
    <Link to={startseite(user.role)} className="brand nav-tip-anker" {...anker}>
      <NavZeichen firma={zeichen} />
      <NavSchriftzug>
        {/* Mehrere Firmen (#504): Der Name unter der Marke zeigt, in welcher Instanz man gerade arbeitet. Ist er länger
            als zwei Zeilen, klappt er beim Überfahren und mit Fokus nach unten ganz auf (nur am Desktop); das
            Element dafür ist für Hilfstechnik verborgen, der Name steht schon in der Marke */}
        {firma && (
          <span className="brand-firma" ref={nameRef}>
            {firma}
          </span>
        )}
        {voll !== null && (
          <span className="brand-firma-voll" aria-hidden="true">
            {voll}
          </span>
        )}
      </NavSchriftzug>
    </Link>
  );
}
