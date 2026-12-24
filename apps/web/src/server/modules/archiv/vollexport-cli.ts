import { parseArgs } from "node:util";
import { formatSize } from "../../../lib/format.ts";
import { userMessage } from "../../errors.ts";
import { fehlertext } from "../../fehlertext.ts";
import type { JahresErgebnis } from "./vollexport.ts";

/*
 * haben export <verzeichnis> [--jahr JJJJ] (#948): schreibt die Jahresarchive in ein Verzeichnis, siehe vollexport.ts.
 * deploy/haben.sh startet dieses Skript; in betrieb/cli.ts geht es nicht, weil betrieb das Modul archiv nicht verwenden
 * darf (scripts/modulgrenzen/schichten.ts).
 *
 * Exit-Codes: 0 fertig, 1 Fehler oder ein Jahr fehlt, 2 falscher Aufruf. Fertige Dateien stehen auf stdout, alles, worum
 * sich jemand kümmern muss, auf stderr.
 */
const HILFE = `Aufruf: haben export <verzeichnis> [--jahr JJJJ]

Schreibt für jedes Jahr mit Daten das Jahresarchiv Haben-<Jahr>-<Datum>.zip in das Verzeichnis, dazu PRUEFSUMMEN.txt.
Mit --jahr nur dieses Jahr (0001 bis 9998); mehrfach möglich. Ohne --jahr schreibt der Befehl nur Jahre von 2000 bis 2100;
andere Jahre mit Daten nennt er. Das Verzeichnis muss es schon geben.
Die Archive sind nicht verschlüsselt. Doku: https://haben.app/installation-instanzen.html#alle-jahre-exportieren`;

/** So viele fehlende Dateien nennt die Konsole je Jahr; die ganze Liste steht in FEHLER.txt */
const HOECHSTENS = 20;

function argumente(): { verzeichnis: string; jahre: number[] | undefined } | "hilfe" | null {
  try {
    const { values, positionals } = parseArgs({
      args: process.argv.slice(2),
      options: { jahr: { type: "string", multiple: true }, help: { type: "boolean", short: "h" } },
      allowPositionals: true,
    });
    if (values.help) return "hilfe";
    const [verzeichnis, ...weitere] = positionals;
    // 9999 nicht: Zum Rechnen braucht das Archiv den ersten Tag des Folgejahres, und Datumsangaben haben vier Stellen
    if (!verzeichnis || weitere.length > 0 || values.jahr?.some((jahr) => !/^(?!0000|9999)\d{4}$/.test(jahr))) return null;
    return { verzeichnis, jahre: values.jahr?.map(Number) };
  } catch {
    return null;
  }
}

/** Dateinamen von Belegen kommen von außen: ohne Steuerzeichen, die das Terminal ausführen würde */
const ohneSteuerzeichen = (text: string) => text.replace(/[\p{Cc}\p{Cf}]/gu, " ");

/** Bei Fehlern der Datenbank und des Dateisystems nur der Code: Ihre Meldungen können Zugangsdaten enthalten */
function grund(fehler: unknown): string {
  const meldung = userMessage(fehler);
  if (meldung) return meldung;
  const ursache = (fehler as { cause?: unknown } | null)?.cause ?? fehler;
  const code = (ursache as { code?: unknown } | null)?.code;
  return typeof code === "string" ? `Fehler ${code}` : fehlertext(ursache);
}

function melden(ergebnis: JahresErgebnis): void {
  if ("fehler" in ergebnis) {
    console.error(ohneSteuerzeichen(`${ergebnis.jahr} nicht exportiert: ${grund(ergebnis.fehler)}`));
    return;
  }
  console.log(`${ergebnis.datei}: ${formatSize(ergebnis.bytes)}`);
  const { fehlend } = ergebnis;
  if (fehlend.length === 0) return;
  const zeilen = fehlend.slice(0, HOECHSTENS).map((zeile) => `  ${ohneSteuerzeichen(zeile)}`);
  if (fehlend.length > HOECHSTENS) zeilen.push(`  … und ${fehlend.length - HOECHSTENS} weitere`);
  const anzahl = fehlend.length === 1 ? "fehlt 1 Datei" : `fehlen ${fehlend.length} Dateien`;
  console.error(`Im Archiv ${ergebnis.jahr} ${anzahl}, siehe auch FEHLER.txt darin:\n${zeilen.join("\n")}`);
}

async function exportieren({ verzeichnis, jahre }: { verzeichnis: string; jahre: number[] | undefined }): Promise<0 | 1> {
  // Erst hier: Die Datenbank prüft beim Laden die Umgebung, Hilfe und Aufruffehler gehen auch ohne
  const { closeDatabase } = await import("../../db/index.ts");
  const { SUMMEN_DATEI, vollexport, vorlaeufigeEntfernen } = await import("./vollexport.ts");
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.once(signal, () => {
      vorlaeufigeEntfernen();
      console.error(`Abgebrochen, der Export ist unvollständig: ${SUMMEN_DATEI} fehlt.`);
      process.exit(1);
    });
  try {
    const ergebnisse = await vollexport({ verzeichnis, jahre, melden });
    const gescheitert = ergebnisse.filter((e) => "fehler" in e).length;
    if (gescheitert > 0) {
      console.error(`Unvollständig: ${gescheitert} von ${ergebnisse.length} Jahren ${gescheitert === 1 ? "fehlt" : "fehlen"}.`);
      return 1;
    }
    console.log(`Fertig: ${ergebnisse.length} ${ergebnisse.length === 1 ? "Jahresarchiv" : "Jahresarchive"} und ${SUMMEN_DATEI} in ${verzeichnis}`);
    return 0;
  } catch (fehler) {
    console.error(ohneSteuerzeichen(`Export abgebrochen: ${grund(fehler)}`));
    return 1;
  } finally {
    await closeDatabase();
  }
}

const args = argumente();
if (args === "hilfe") {
  console.log(HILFE);
} else if (args) {
  process.exitCode = await exportieren(args);
} else {
  console.error(HILFE);
  process.exitCode = 2;
}
