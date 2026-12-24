import type { KapgSteuern } from "@haben/core";
import { Link } from "@tanstack/react-router";
import { formatDate } from "../../lib/format.ts";
import { sperrendePunkte, type Punkt } from "../../lib/jahresabschluss.ts";
import { Ablauf } from "../Ablauf.tsx";

export const ABSCHLUSS_SCHRITTE = ["Offene Punkte klären", "Steuern", "Abschließen", "E-Bilanz senden", "Hinterlegen"] as const;

/** Ist für das Jahr noch eine Steuerrückstellung zu buchen? Eine Erstattung bucht Haben nicht (KapgSteuern, Ablauf) */
export const rueckstellungZuBuchen = (s: KapgSteuern | null) => Boolean(s && (s.rueckstellung.kst > 0 || s.rueckstellung.gewst > 0));

/** Was die Abschluss-Seite einer GmbH oder UG schon weiß, soweit der Ablauf es braucht */
export interface AbschlussLage {
  year: number;
  closed: boolean;
  /** Offene Punkte, die den Abschluss sperren */
  fehler: number;
  /** Hebesatz und Vorträge gespeichert; eine Rückstellung, die noch zu buchen ist */
  steuern: { gespeichert: boolean; rueckstellungOffen: boolean };
  /** Aus Haben gesendet oder als außerhalb übermittelt vermerkt (#2174) */
  ebilanzErledigt: boolean;
  /** Frist der Hinterlegung (JJJJ-MM-TT); null im laufenden Jahr, das sich noch nicht abschließen lässt */
  hinterlegung: { frist: string; fristAbgelaufen: boolean } | null;
  /** Als hinterlegt vermerkt (#2174) */
  hinterlegt: boolean;
}

/** Was die Seite lädt, soweit der Ablauf es liest (getJahresabschluss einer GmbH oder UG) */
export interface AbschlussDaten {
  year: number;
  status: unknown;
  issues: readonly Punkt[];
  /** Fehlende AfA; bucht der Abschluss sie mit, sperrt sie ihn nicht (#3545) */
  afaBuchen: { mitAbschluss: boolean } | null;
  steuern: { gespeichert: boolean; steuern: KapgSteuern | null } | null;
  ebilanz: { sent: unknown; vermerk: unknown } | null;
  hinterlegung: { frist: string; fristAbgelaufen: boolean; hinterlegt: unknown } | null;
}

/** Der Stand aus den geladenen Daten: Nur Fehler sperren den Abschluss, ein Hinweis nicht (sperrendePunkte) */
export function abschlussLage(data: AbschlussDaten): AbschlussLage {
  return {
    year: data.year,
    closed: Boolean(data.status),
    fehler: sperrendePunkte(data).length,
    steuern: { gespeichert: Boolean(data.steuern?.gespeichert), rueckstellungOffen: rueckstellungZuBuchen(data.steuern?.steuern ?? null) },
    ebilanzErledigt: Boolean(data.ebilanz?.sent || data.ebilanz?.vermerk),
    hinterlegung: data.hinterlegung && { frist: data.hinterlegung.frist, fristAbgelaufen: data.hinterlegung.fristAbgelaufen },
    hinterlegt: Boolean(data.hinterlegung?.hinterlegt),
  };
}

export interface AbschlussStand {
  /** null, wenn alle Schritte erledigt sind */
  schritt: 1 | 2 | 3 | 4 | 5 | null;
  /** Nur, wenn ein Schritt vor dem aktuellen nachzuholen ist oder einer danach schon erledigt */
  erledigt?: boolean[];
  /**
   * Was als Nächstes zu tun ist, der Anker des Abschnitts dazu und, bei E-Bilanz und Hinterlegen, die Frist der Hinterlegung;
   * null, wenn nichts mehr zu tun ist
   */
  naechster: { text: string; ziel: string; frist?: string } | null;
  /** Nach dem Abschluss: Link zu den Ausschüttungen im Satz, kein eigener Schritt (Tristan im Issue) */
  ausschuettung: boolean;
}

/**
 * Wo der Jahresabschluss steht (#2115): erst die offenen Punkte, die den Abschluss sperren, dann Hebesatz und Vorträge samt
 * Rückstellungen, dann abschließen, die E-Bilanz senden und hinterlegen. Erledigt ist die E-Bilanz mit der Sendung aus Haben
 * oder dem Vermerk „außerhalb übermittelt“, das Hinterlegen mit dem Vermerk „hinterlegt am“ (#2174). Solange die E-Bilanz
 * offen ist, nennt der Satz schon die Frist der Hinterlegung. Hebesatz und Vorträge lassen sich nach dem Abschluss noch
 * speichern (#2119); fehlen sie dann, ist „Steuern“ wieder der aktuelle Schritt, „Abschließen“ bleibt erledigt.
 */
export function abschlussStand(lage: AbschlussLage): AbschlussStand {
  const angaben = { text: "Hebesatz und Verlustvorträge speichern", ziel: "steuern-heading" };
  if (lage.closed) {
    if (!lage.steuern.gespeichert) {
      return { schritt: 2, erledigt: [true, false, true, lage.ebilanzErledigt, lage.hinterlegt], naechster: angaben, ausschuettung: true };
    }
    const h = lage.hinterlegung;
    if (!lage.ebilanzErledigt) {
      if (lage.hinterlegt) {
        const naechster = { text: "E-Bilanz an das Finanzamt senden", ziel: "ebilanz-heading" };
        return { schritt: 4, erledigt: [true, true, true, false, true], naechster, ausschuettung: true };
      }
      // Die Frist der Hinterlegung steht schon hier, damit sie nicht untergeht, solange die E-Bilanz offen ist
      const hinterlegen = h && (h.fristAbgelaufen ? `die Frist der Hinterlegung lief am ${formatDate(h.frist)} ab` : `hinterlegen bis ${formatDate(h.frist)}`);
      const naechster = { text: "E-Bilanz an das Finanzamt senden", ziel: "ebilanz-heading", ...(hinterlegen ? { frist: hinterlegen } : {}) };
      return { schritt: 4, naechster, ausschuettung: true };
    }
    if (lage.hinterlegt) return { schritt: null, naechster: null, ausschuettung: true };
    const frist = h && (h.fristAbgelaufen ? `die Frist lief am ${formatDate(h.frist)} ab` : `bis ${formatDate(h.frist)}`);
    return {
      schritt: 5,
      naechster: { text: "Bilanz beim Unternehmensregister hinterlegen", ziel: "hinterlegung-heading", ...(frist ? { frist } : {}) },
      ausschuettung: true,
    };
  }
  if (lage.fehler > 0) {
    return {
      schritt: 1,
      naechster: { text: lage.fehler === 1 ? "Offenen Punkt klären" : `${lage.fehler} offene Punkte klären`, ziel: "issues-heading" },
      ausschuettung: false,
    };
  }
  if (!lage.steuern.gespeichert) return { schritt: 2, naechster: angaben, ausschuettung: false };
  if (lage.steuern.rueckstellungOffen) return { schritt: 2, naechster: { text: "Steuerrückstellungen buchen", ziel: "steuern-heading" }, ausschuettung: false };
  const abschliessen = `${lage.year} abschließen, sobald die Steuerberatung den Abschluss freigegeben hat`;
  return { schritt: 3, naechster: { text: abschliessen, ziel: "close-heading" }, ausschuettung: false };
}

/**
 * Leiste der fünf Schritte über dem Jahresabschluss, darunter der nächste Schritt mit Link zum Abschnitt. Nach dem Abschluss
 * nennt der Satz die Ausschüttung: Sie hat eine eigene Seite und folgt dem Feststellungsbeschluss.
 */
export function AbschlussAblauf({ data }: { data: AbschlussDaten }) {
  const { schritt, erledigt, naechster, ausschuettung } = abschlussStand(abschlussLage(data));
  return (
    <Ablauf
      label="Ablauf des Jahresabschlusses"
      schritte={ABSCHLUSS_SCHRITTE}
      schritt={schritt}
      erledigt={erledigt}
      satz={
        <>
          {naechster ? (
            <>
              Nächster Schritt: <a href={`#${naechster.ziel}`}>{naechster.text}</a>
              {naechster.frist && `, ${naechster.frist}`}
            </>
          ) : (
            "Alle Schritte sind erledigt"
          )}
          {ausschuettung && (
            <>
              . Nach dem Feststellungsbeschluss: <Link to="/ausschuettungen">Ausschüttung buchen</Link>
            </>
          )}
        </>
      }
    />
  );
}
