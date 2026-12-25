import { positionNumbers } from "@haben/core";
import { fehlendePflichtfelder, ohnePflichtwerte, pflichtfelderDer } from "../../../lib/pflichtfelder.ts";
import type { Db, Tx } from "../../db/index.ts";
import { activeArticlesByNumber } from "../stammdaten/index.ts";

// Pflichtfelder der Artikel an den Positionen einer Rechnung (#1142); was sie sind und wo ihre Werte stehen: lib/pflichtfelder.ts

type Position = { itemNumber?: string | null; description: string; detail?: string | null };

const artikelDer = (q: Db | Tx, lines: readonly Position[]) =>
  activeArticlesByNumber(
    q,
    lines.map((line) => line.itemNumber?.trim() ?? ""),
  );

/** So viele fehlende Angaben stehen einzeln in der Meldung. Bei vielen Artikeln gleicher Nummer wäre sie sonst ohne Grenze */
const EINZELN_MAX = 20;
const BEZEICHNUNG_MAX = 80;

function gekuerzt(bezeichnung: string): string {
  const zeichen = Array.from(bezeichnung);
  return zeichen.length > BEZEICHNUNG_MAX ? `${zeichen.slice(0, BEZEICHNUNG_MAX - 1).join("")}…` : bezeichnung;
}

/** Fehlende Pflichtfelder je Position, mit deren Nummer wie auf dem Blatt; leere Liste = nichts */
export async function pflichtfeldIssues(
  q: Db | Tx,
  lines: readonly (Position & Parameters<typeof positionNumbers>[0][number])[],
  groupedNumbering: boolean,
): Promise<string[]> {
  const articles = await artikelDer(q, lines);
  if (articles.length === 0) return [];
  const nummern = positionNumbers(lines, groupedNumbering);
  const issues: string[] = [];
  for (const [i, line] of lines.entries()) {
    for (const feld of fehlendePflichtfelder(line, articles)) {
      if (issues.length === EINZELN_MAX) return [...issues, "weitere Pflichtfelder fehlen"];
      issues.push(`Position ${nummern[i]} („${gekuerzt(line.description)}“): ${feld} fehlt`);
    }
  }
  return issues;
}

/** Positionen ohne die Werte der Pflichtfelder, für die Kopie einer Rechnung: Die nächste Leistung hat ihre eigenen */
export async function ohneWertePflichtfelder<L extends Position & { detail: string }>(q: Db | Tx, lines: L[]): Promise<L[]> {
  const articles = await artikelDer(q, lines);
  return lines.map((line) => ({ ...line, detail: ohnePflichtwerte(line.detail, pflichtfelderDer(line, articles)) }));
}
