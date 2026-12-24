import { eq } from "drizzle-orm";
import { ZodError } from "zod";
import { schema, type Tx } from "../../db/index.ts";
import { UserError, userMessage } from "../../errors.ts";
import { DocumentError } from "./document-error.ts";
import type { Document } from "./documents.ts";

/*
 * Gemeinsames für das Ändern (beleg-aendern.ts) und Buchen (beleg-freigabe.ts) von Belegen über die REST-API (#439): die
 * Version, die das Programm gelesen hat, geprüft unter der Zeilensperre, und die Ablehnung mit Feld und Grund.
 */

export interface FreigabeHinweis {
  /** Feld in der Schreibweise der REST-API, etwa lines oder statedGross; leer, wenn der Hinweis den ganzen Beleg betrifft */
  path: string;
  message: string;
}

export type FreigabeAblehnung = { ok: false; code: "not_found" | "conflict" | "unprocessable"; message: string; issues?: FreigabeHinweis[] };

/** Bei „unprocessable“ immer mit issues (#439): ohne einzelnes Feld gilt der Grund dem ganzen Beleg (path leer) */
export const abgelehnt = (code: FreigabeAblehnung["code"], message: string, issues: FreigabeHinweis[] = []): FreigabeAblehnung => ({
  ok: false,
  code,
  message,
  ...(issues.length > 0 ? { issues } : code === "unprocessable" ? { issues: [{ path: "", message }] } : {}),
});

/** Version eines Belegs, wie GET /belege/{id} sie nennt und PATCH und Buchen sie verlangen; in Haben der Stand der Seite (lockOpen) */
export const belegVersion = (doc: Pick<Document, "updatedAt">): string => doc.updatedAt.toISOString();

/**
 * Felder der Eingabe (documentInputSchema) in der Schreibweise der REST-API. Den Haken zum Durchschnittssatz § 24 setzt nur
 * Haben; über die API liegt der Grund am Satz der Position
 */
const API_FELD: Record<string, string> = { positions: "lines", lautBelegVerworfen: "verworfeneSaetze", averageTaxRateApplies: "lines" };
const apiFeld = (feld: string) => API_FELD[feld] ?? feld;

/** Was nur das Formular in Haben rechnet oder bestätigt, sodass die API den Beleg nicht ändert; null, wenn sie es kann */
export function nurImFormular(doc: Document): string | null {
  if (doc.abrechnung) return "Betrag und Saldo einer Abrechnung über einen Zeitraum prüft das Formular in Haben.";
  if (doc.averageTaxRateApplies) return "Den Durchschnittssatz nach § 24 UStG bestätigt das Formular in Haben.";
  return null;
}

/** Beleg mit Zeilensperre, wenn ihn die API mit dieser Version ändern darf; sonst der Grund */
export async function sperrenMitVersion(tx: Tx, id: string, version: string): Promise<Document | FreigabeAblehnung> {
  const [doc] = await tx.select().from(schema.documents).where(eq(schema.documents.id, id)).for("update");
  if (!doc) return abgelehnt("not_found", "Beleg nicht gefunden.");
  if (doc.lockedAt) return abgelehnt("conflict", "Der Beleg ist gebucht und lässt sich nicht mehr ändern.");
  return versionsProblem(doc, version) ?? doc;
}

export function versionsProblem(doc: Document, version: string): FreigabeAblehnung | null {
  if (doc.extractionStatus === "wartet" || doc.extractionStatus === "laeuft") {
    return abgelehnt("conflict", "Der Beleg wird gerade ausgelesen. Lies ihn danach neu.");
  }
  if (belegVersion(doc) === version) return null;
  // Die neue Version steht nur in GET /belege/{id}: Wer schreibt, hat den Beleg neu gelesen und geprüft
  const text = "Der Beleg wurde seit dem Lesen geändert. Lies ihn neu und prüfe ihn noch einmal.";
  return abgelehnt("conflict", text, [{ path: "version", message: "Nicht mehr aktuell" }]);
}

/**
 * Fachfehler aus Speichern oder Buchen als Ablehnung; die Transaktion ist dann zurückgerollt. Die Gründe kommen, wie sie
 * geworfen wurden, nicht aus einer zweiten Prüfung: So steht in issues jeder, den auch die Meldung nennt.
 */
export function alsAblehnung(error: unknown): FreigabeAblehnung {
  const message = userMessage(error);
  if (message === undefined) throw error;
  // Eine Prüfung des Eingabeschemas nennt das Feld im Pfad, wie userClientError es für das Formular liest
  if (error instanceof ZodError) {
    return abgelehnt(
      "unprocessable",
      message,
      error.issues.map((issue) => ({ path: apiFeld(String(issue.path[0] ?? "")), message: issue.message })),
    );
  }
  if (error instanceof DocumentError && error.hinweise.length > 0) {
    return abgelehnt(
      "unprocessable",
      message,
      error.hinweise.map(({ feld, text }) => ({ path: feld ? apiFeld(feld) : "", message: text })),
    );
  }
  const felder = error instanceof UserError ? error.felder : [];
  return abgelehnt(
    "unprocessable",
    message,
    felder.map((feld) => ({ path: apiFeld(feld), message })),
  );
}
