import { gruppenAus } from "@haben/core";
import type { Rolle } from "../lib/rollen.ts";

/*
 * Gruppenentscheidung im SSO-Modus, ohne Server- oder Datenbankbezug. Erwartet ein Array aus Zeichenketten, wie es etwa
 * Authelia über UserInfo liefert (https://www.authelia.com/integration/openid-connect/openid-connect-1.0-claims/#groups).
 */

export interface GroupConfig {
  /** Name genau eines Claims, wörtlich nachgeschlagen, nie als Pfad ausgewertet */
  claim: string;
  inhaber: string;
  steuerberatung: string;
  vertrieb?: string;
}

/** fehlt: kein Claim; ungueltig: kein Array aus Zeichenketten; keine: keine passende Gruppe; beide: mehr als eine Haben-Gruppe */
export type GroupRejection = "fehlt" | "ungueltig" | "keine" | "beide";

export type GroupDecision = { ok: true; role: Rolle; groups: readonly string[] } | { ok: false; reason: GroupRejection };

/**
 * Rolle aus den Gruppen der UserInfo-Antwort: exakt und groß-/kleinschreibungssensitiv, fremde Gruppen zählen nicht.
 * Genau eine der Haben-Gruppen gibt Zugang, alles andere verweigert ihn.
 */
export function decideRole(profile: Record<string, unknown>, config: GroupConfig): GroupDecision {
  // Dieselbe Auswertung des Claims wie im Firmenportal (apps/firmenportal)
  const ergebnis = gruppenAus(profile, config.claim);
  if ("fehler" in ergebnis) return { ok: false, reason: ergebnis.fehler };
  const groups = ergebnis.gruppen;
  const rollen = (["inhaber", "steuerberatung", "vertrieb"] as const).filter((rolle) => config[rolle] && groups.includes(config[rolle]));
  if (rollen.length > 1) return { ok: false, reason: "beide" };
  return rollen[0] ? { ok: true, role: rollen[0], groups } : { ok: false, reason: "keine" };
}

/** Höchstens 15 Minuten gilt eine Haben-Berechtigung, ohne Verlängerung durch Aktivität */
export const SSO_PROOF_MS = 15 * 60_000;
