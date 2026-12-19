import { Zugangsmarke } from "./Schriftzug.tsx";
import { produktname } from "../lib/produktname.ts";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef } from "react";

/**
 * Karte der Seiten außerhalb der App (Anmeldung, Ersteinrichtung, Einladung, neues Passwort, Zustimmung eines KI-Assistenten,
 * Fehlerseite ohne Layout): Marke, Überschrift, Inhalt. Jede Karte ohne Formular braucht einen Weg weiter, meist einen Link
 * in `.actions`. `fokus` setzt den Fokus beim Erscheinen auf die Überschrift, wenn die Karte ein Formular ersetzt, in dem er
 * stand: So liest der Screenreader das Ergebnis vor, statt dass der Fokus auf `body` fällt.
 */
export function AuthKarte({ titel, fokus = false, children }: { titel: ReactNode; fokus?: boolean; children: ReactNode }) {
  const ueberschrift = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (fokus) ueberschrift.current?.focus();
  }, [fokus]);
  return (
    <main className="auth-page">
      <div className="card auth-card">
        <div className="brand">
          <Zugangsmarke>{produktname()}</Zugangsmarke>
        </div>
        <h1 ref={ueberschrift} tabIndex={fokus ? -1 : undefined}>
          {titel}
        </h1>
        {children}
      </div>
    </main>
  );
}

/** Weg weiter von einer Karte ohne Formular, etwa nach einem ungültigen Link (Einladung, neues Passwort) */
export function ZurAnmeldung() {
  return (
    <div className="actions">
      <Link to="/login" className="btn btn-primary">
        Zur Anmeldung
      </Link>
    </div>
  );
}
