import { inkOnAccent, needsEdgeOnNav } from "@haben/core";
import { type KeyboardEvent as TastenEreignis, useEffect, useId, useRef, useState } from "react";
import type { AndereFirma } from "../lib/firmen.ts";
import { subscribeNavCollapsed } from "../lib/nav-rail.ts";
import { DESKTOP_MEDIA } from "../lib/use-einklapp-kuerzel.ts";
import { useVollerName } from "../lib/use-voller-name.ts";
import { Field } from "./Field.tsx";
import { Icon } from "./Icon.tsx";
import { weiter } from "./NavFlyout.tsx";

/** Ab so vielen anderen Firmen bekommt die Liste ein Suchfeld */
const SUCHE_AB = 20;

/**
 * Das Firmenportal zeigt die Liste mit ?von=haben auch dann, wenn es nur diese eine Firma gibt, statt gleich hierher
 * zurückzuleiten. Welche Firmen es gibt, weiß es selbst, aus den Gruppen beim Anmeldedienst.
 */
export const portalLink = (url: string) => `${url}/?von=haben`;

/** Anfangsbuchstabe in der Farbe der Firma (#3918), ohne Farbe in der Fläche der Navigation; der Name steht daneben */
function FirmaKachel({ name, farbe }: AndereFirma) {
  return (
    <span
      className={farbe && needsEdgeOnNav(farbe) ? "firma-kachel brand-mark-kante" : "firma-kachel"}
      style={farbe ? { background: farbe, color: inkOnAccent(farbe) } : undefined}
      aria-hidden="true"
    >
      {Array.from(name)[0]!.toLocaleUpperCase("de")}
    </span>
  );
}

interface FirmaListeProps {
  andere: AndereFirma[];
  /** Mit Firmenportal steht „Zum Firmenportal“ als letzter Eintrag unter den Firmen */
  firmenportal: string | null;
}

/** Liste der anderen Firmen inkl. Suchfeld ab 20 Einträgen, gemeinsam für Dropdown, Handy-Menü und Flyout */
export function FirmaListe({ andere, firmenportal }: FirmaListeProps) {
  const [suche, setSuche] = useState("");
  const mitSuche = andere.length >= SUCHE_AB;
  const gesucht = suche.trim().toLocaleLowerCase("de");
  const treffer = gesucht ? andere.filter((firma) => firma.name.toLocaleLowerCase("de").includes(gesucht)) : andere;
  return (
    <>
      {mitSuche && (
        <Field label="Firma suchen" hideLabel className="firma-suche">
          {(control) => (
            <input {...control} type="search" placeholder="Firma suchen" autoComplete="off" value={suche} onChange={(event) => setSuche(event.target.value)} />
          )}
        </Field>
      )}
      <ul className="firma-liste">
        {treffer.map((firma) => (
          <li key={firma.url}>
            <a href={firma.url} className="nav-link">
              <FirmaKachel {...firma} />
              {firma.name}
            </a>
          </li>
        ))}
      </ul>
      {mitSuche && (
        <p className="firma-leer" role="status">
          {treffer.length === 0 ? "Keine Firma gefunden." : ""}
        </p>
      )}
      {firmenportal && (
        <div className="firma-portal">
          <a href={portalLink(firmenportal)} className="nav-link">
            <Icon name="company" />
            Zum Firmenportal
          </a>
        </div>
      )}
    </>
  );
}

/** Auf- und Zuklappen der Liste, gemeinsam für Dropdown und Handy-Menü */
function useAufklappen() {
  const [open, setOpen] = useState(false);
  const [renderKey, setRenderKey] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const auswahl = useRef<HTMLDivElement>(null);
  const auswahlId = useId();

  function toggle() {
    setRenderKey((k) => k + 1);
    setOpen((war) => !war);
  }

  useEffect(() => {
    if (!open) return;
    // Fokus ins Suchfeld, ohne Suchfeld auf die erste Firma
    auswahl.current?.querySelector<HTMLElement>("input, a")?.focus({ preventScroll: true });
    // Klick daneben und Tab aus der Liste schließen. Der Zeiger schließt erst mit dem Klick, nicht schon beim Drücken
    // und nicht über den Fokus, den das Drücken setzt: Am Handy steht die Liste im Fluss, mit ihr rutschten die
    // Menüpunkte unter dem Finger weg, und der Klick auf einen von ihnen ginge verloren
    let zeiger = false;
    const druck = () => {
      zeiger = true;
    };
    // Der Weg des Klicks statt seines Ziels: Der aufgeklappte Name im Knopf ist nach dem Klick schon aus dem Dokument
    const daneben = (event: Event) => {
      if (!root.current || !event.composedPath().includes(root.current)) setOpen(false);
    };
    const fokus = (event: Event) => {
      if (!zeiger) daneben(event);
    };
    const taste = (event: KeyboardEvent) => {
      zeiger = false;
      if (event.key !== "Escape") return;
      // Vor den Tasten der Seite (Esc in der Belegansicht geht sonst zurück zur Liste)
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", druck, true);
    document.addEventListener("click", daneben);
    document.addEventListener("focusin", fokus);
    window.addEventListener("keydown", taste, true);
    return () => {
      document.removeEventListener("pointerdown", druck, true);
      document.removeEventListener("click", daneben);
      document.removeEventListener("focusin", fokus);
      window.removeEventListener("keydown", taste, true);
    };
  }, [open]);

  // Eingeklappt und auf der anderen Seite der Breite ist diese Fassung verborgen; offen finge sie dort Escape ab
  useEffect(() => {
    if (!open) return;
    const zu = () => setOpen(false);
    const breite = window.matchMedia(DESKTOP_MEDIA);
    breite.addEventListener("change", zu);
    const abmelden = subscribeNavCollapsed(zu);
    return () => {
      breite.removeEventListener("change", zu);
      abmelden();
    };
  }, [open]);

  /** ↑/↓ wandern von Link zu Link wie im Flyout; das Suchfeld behält seine Pfeile */
  function pfeile(event: TastenEreignis) {
    const schritt = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (!schritt || !auswahl.current || (event.target as HTMLElement).closest("input")) return;
    event.preventDefault();
    event.stopPropagation();
    weiter(auswahl.current.querySelectorAll<HTMLElement>("input, a"), schritt);
  }

  return {
    open,
    renderKey,
    toggle,
    root,
    knopf: { ref: button, "aria-expanded": open, "aria-controls": auswahlId },
    // Bleibt im Dokument, damit aria-controls immer ein Ziel hat
    bereich: { ref: auswahl, id: auswahlId, role: "group", "aria-label": "Firma wechseln", hidden: !open, onKeyDown: pfeile },
  };
}

/**
 * Firma wechseln (#504) am ausgeklappten Desktop: Der Name der eigenen Firma unter „Haben“ ist der Knopf (#3918), die Instanzen
 * der anderen Firmen stehen in einem schwebenden Menü darunter. Die Firmen sind Links im selben Tab, deshalb eine Liste und
 * kein `role="menu"`.
 */
export function FirmaDropdown({ firma, ...liste }: FirmaListeProps & { firma: string | null }) {
  const { open, renderKey, toggle, root, knopf, bereich } = useAufklappen();
  const { nameRef, voll, zuklappen, anker } = useVollerName();
  return (
    <div className="firma-dropdown" ref={root}>
      <button
        type="button"
        className="firma-dropdown-knopf"
        {...knopf}
        {...anker}
        onClick={() => {
          zuklappen();
          toggle();
        }}
      >
        {firma && <span className="visually-hidden">Firma wechseln: </span>}
        <span className="firma-dropdown-name" ref={nameRef}>
          {firma ?? "Firma wechseln"}
        </span>
        <Icon name="chevron-down" size={16} />
        {/* Nicht bei offener Liste, dort läge er über den ersten Firmen */}
        {voll !== null && !open && (
          <span className="brand-firma-voll" aria-hidden="true">
            {voll}
          </span>
        )}
      </button>
      <div className="firma-dropdown-menue" {...bereich}>
        <FirmaListe key={renderKey} {...liste} />
      </div>
    </div>
  );
}

/**
 * Firma wechseln (#504) am Handy: eine Zeile im Menü, unter der die Liste im Fluss aufklappt. Der Name der eigenen Firma steht
 * dort in der Kopfzeile neben dem Menüknopf. Am Desktop verborgen, dort gilt `FirmaDropdown`.
 */
export function FirmaWechsler(liste: FirmaListeProps) {
  const { renderKey, toggle, root, knopf, bereich } = useAufklappen();
  return (
    <div className="firma-wechsler firma-wechsler-handy" ref={root}>
      <button type="button" className="nav-link firma-wechsler-knopf" {...knopf} onClick={toggle}>
        {/* Das Gebäude wie eingeklappt und bei den Menüpunkten; der Name der Zeile bleibt der Text (Symbol aria-hidden) */}
        <Icon name="company" />
        <span className="firma-wechsler-text">Firma wechseln</span>
        <Icon name="chevron-down" size={16} />
      </button>
      <div {...bereich}>
        <FirmaListe key={renderKey} {...liste} />
      </div>
    </div>
  );
}

/**
 * Nur mit Firmenportal, ohne andere Firmen in HABEN_FIRMEN (#504, Stufe 2, HABEN_FIRMENPORTAL_URL), steht an der Stelle von
 * „Firma wechseln“ ein Link ins Firmenportal im selben Tab. Er heißt „Zum Firmenportal“, weil er nichts aufklappt, sondern
 * aus Haben hinausführt.
 */
export function ZumFirmenportal({ url }: { url: string }) {
  return (
    <div className="firma-wechsler">
      <a href={portalLink(url)} className="nav-link firma-wechsler-knopf">
        <Icon name="company" />
        <span className="firma-wechsler-text">Zum Firmenportal</span>
        <Icon name="chevron-right" size={16} />
      </a>
    </div>
  );
}
