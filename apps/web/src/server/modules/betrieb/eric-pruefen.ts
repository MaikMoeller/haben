import { resolve } from "node:path";
import { kalenderjahr } from "@haben/core";
import { ericHomeIn, ericPruefungAlsText, parseWorkerCommand, pruefeEric, PRODUKT_VERSION } from "@haben/elster";
import { today } from "../../today.ts";

/**
 * `haben eric pruefen [--json]` (#3204): ERiC prüfen ohne Zertifikat, Sendung und Datenbank. Liest die Umgebung selbst
 * wie env.ts (ERIC_HOME, sonst ERIC_DIR; leere Werte gelten als nicht gesetzt), denn env() verlangt die Variablen der App.
 * Gibt den Exit-Code zurück: 0 nur, wenn ERiC alle Proben annimmt.
 */
export async function ericPruefenAusgeben(json: boolean, umgebung: NodeJS.ProcessEnv = process.env): Promise<number> {
  const gesetzt = (name: string) => umgebung[name]?.trim() || undefined;
  const pruefung = await pruefeEric({
    ericHome: gesetzt("ERIC_HOME") ?? ericHomeIn(resolve(gesetzt("ERIC_DIR") ?? "data/eric")),
    herstellerId: gesetzt("ELSTER_HERSTELLER_ID"),
    arch: process.arch,
    workerPath: gesetzt("ERIC_WORKER_PATH"),
    workerCommand: parseWorkerCommand(umgebung.ERIC_WORKER_COMMAND),
    jahr: kalenderjahr(today()),
    produktVersion: PRODUKT_VERSION,
  });
  console.log(json ? JSON.stringify(pruefung) : ericPruefungAlsText(pruefung));
  return pruefung.ok ? 0 : 1;
}
