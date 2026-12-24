import { createHash } from "node:crypto";
import { appendFile, close, fstat, fsync, openSync, rmSync } from "node:fs";
import { access, constants, lstat, realpath, rename, rm, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { runReadOnly } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import { env } from "../../env.ts";
import { ERSTES_JAHR, LETZTES_JAHR } from "../../../lib/jahre.ts";
import { UserError } from "../../errors.ts";
import { storageContents, storageKeyId } from "../../storage.ts";
import { belegspeicherPruefen } from "../betrieb/index.ts";
import { exportFilename, exportYear } from "./export.ts";
import { jahreMitDaten } from "./vollexport-jahre.ts";

/*
 * Vollexport (#948): die Jahresarchive mehrerer Jahre als Dateien in einem Verzeichnis, mit demselben Inhalt wie der
 * Download. Die Kommandozeile dazu ist vollexport-cli.ts (haben export).
 *
 * Der ganze Lauf steht in runReadOnly: Er ändert keine Daten und hinterlässt nichts im Änderungsprotokoll. Vorhandene
 * Dateien überschreibt er nicht. Ein ZIP bekommt seinen Namen erst, wenn es fertig ist, und die Prüfsummen kommen zuletzt.
 */

export const SUMMEN_DATEI = "PRUEFSUMMEN.txt";
/** Endung, solange eine Datei noch geschrieben wird */
const VORLAEUFIG = ".teil";

export type JahresErgebnis = { jahr: number; datei: string } & (
  | {
      bytes: number;
      sha256: string;
      /** Was im Archiv fehlt, wie in dessen FEHLER.txt */
      fehlend: string[];
    }
  | { fehler: unknown }
);

interface Auftrag {
  verzeichnis: string;
  /** Ohne Angabe alle Jahre mit Daten */
  jahre?: readonly number[];
  now?: Date;
  /** Bekommt jedes Ergebnis, sobald das Jahr fertig oder gescheitert ist */
  melden?: (ergebnis: JahresErgebnis) => void;
}

/** Schreibt die Archive nacheinander. Scheitert ein Jahr, folgen die übrigen trotzdem; die Prüfsummen nennen nur fertige ZIPs */
export function vollexport({ verzeichnis, jahre, now = new Date(), melden }: Auftrag): Promise<JahresErgebnis[]> {
  return runReadOnly(async () => {
    const ziel = await zielordner(verzeichnis);
    await belegschluesselPruefen();
    await firmendatenPruefen();
    const auswahl = [...new Set(jahre ?? (await jahreMitDaten(now)))].sort((a, b) => a - b);
    await nichtsVorhanden(ziel, [SUMMEN_DATEI, ...auswahl.map((jahr) => exportFilename(jahr, now))]);

    const ergebnisse: JahresErgebnis[] = [];
    for (const jahr of auswahl) {
      const ergebnis = jahre || (jahr >= ERSTES_JAHR && jahr <= LETZTES_JAHR) ? await jahrSchreiben(ziel, jahr, now) : ausserhalb(jahr, now);
      ergebnisse.push(ergebnis);
      melden?.(ergebnis);
    }
    // Format von sha256sum, wie pruefsummen.sha256 im Archiv
    const summen = ergebnisse.flatMap((e) => ("sha256" in e ? [`${e.sha256}  ${e.datei}\n`] : []));
    if (summen.length > 0) await dateiSchreiben(join(ziel, SUMMEN_DATEI), [new TextEncoder().encode(summen.join(""))]);
    return ergebnisse;
  });
}

/**
 * Wie vor dem Start der App (betrieb/belegspeicher-start-cli.ts), den `--entrypoint haben` auslässt: Mit fehlendem oder
 * falschem Schlüssel entstünden Archive ohne Belege. Eine eigene Meldung, weil hier nichts umzustellen ist.
 */
async function belegschluesselPruefen(): Promise<void> {
  if (belegspeicherPruefen(await storageContents(), storageKeyId()))
    throw new UserError(
      "Die Belegdateien passen nicht zu STORAGE_ENCRYPTION_KEY, in den Archiven fehlten sonst Belege. Gib dem Befehl denselben Schlüssel mit wie der App; hat die App keinen, lass ihn weg. Startet auch die App nicht, steht der nächste Schritt in ihrem Log.",
    );
}

/** Fehlt die Firmenzeile, legt loadCompany sie beim Lesen an; hier wird nichts angelegt, also scheiterte jedes Jahr */
async function firmendatenPruefen(): Promise<void> {
  const firma = await db.select({ id: schema.company.id }).from(schema.company);
  if (firma.length === 0) throw new UserError("In dieser Instanz gibt es noch keine Firmendaten. Ohne sie entsteht kein Jahresarchiv.");
}

/** Meist ein Tippfehler in einem Datum. Das Jahr gilt als gescheitert: Wer danach die Instanz löscht, muss davon wissen */
const ausserhalb = (jahr: number, now: Date): JahresErgebnis => ({ jahr, datei: exportFilename(jahr, now), fehler: new UserError(ausserhalbGrund(jahr)) });

function ausserhalbGrund(jahr: number): string {
  // Wie bei --jahr (vollexport-cli.ts)
  if (jahr > 9998) return "Dieses Archiv kann Haben nicht erstellen, auch nicht mit --jahr. Meist steckt ein Tippfehler in einem Datum.";
  // Nur das erste Jahr ist bekannt: Der Lauf sucht die Jahre einer Anlage erst ab ERSTES_JAHR
  const anlage = jahr < ERSTES_JAHR ? ` Eine Anlage oder ein geleastes Fahrzeug von damals steht auch in den Jahren danach bis ${ERSTES_JAHR - 1}.` : "";
  return `Von selbst schreibt der Befehl nur die Jahre ${ERSTES_JAHR} bis ${LETZTES_JAHR}. Meist steckt ein Tippfehler in einem Datum; das Archiv bekommst du mit --jahr ${String(jahr).padStart(4, "0")}.${anlage}`;
}

async function jahrSchreiben(ziel: string, jahr: number, now: Date): Promise<JahresErgebnis> {
  const datei = exportFilename(jahr, now);
  const fehlend: string[] = [];
  try {
    return { jahr, datei, ...(await dateiSchreiben(join(ziel, datei), exportYear(jahr, now, fehlend))), fehlend };
  } catch (fehler) {
    return { jahr, datei, fehler };
  }
}

/** Der wirkliche Pfad des Verzeichnisses. Es wird nicht angelegt: Im Container ginge ein vertippter Pfad mit dem Container verloren */
async function zielordner(verzeichnis: string): Promise<string> {
  const pfad = resolve(verzeichnis);
  const ziel = await realpath(pfad).catch((fehler: NodeJS.ErrnoException) => {
    if (fehler.code === "ENOENT") throw new UserError(`Das Verzeichnis ${pfad} gibt es nicht. Leg es an; im Container muss es eingehängt sein.`);
    throw fehler;
  });
  if (!(await stat(ziel)).isDirectory()) throw new UserError(`${pfad} ist kein Verzeichnis.`);
  // Die Archive sind nicht verschlüsselt; im Ordner der Belegdateien kämen sie außerdem ins Backup
  const belege = await realpath(env().DOCUMENTS_DIR).catch(() => resolve(env().DOCUMENTS_DIR));
  const weg = relative(belege, ziel);
  if (weg !== ".." && !weg.startsWith(`..${sep}`)) throw new UserError(`${pfad} gehört zur Belegablage von Haben. Nimm ein anderes Verzeichnis.`);
  await access(ziel, constants.W_OK | constants.X_OK).catch((fehler: NodeJS.ErrnoException) => {
    throw new UserError(`${pfad} ist nicht beschreibbar (${fehler.code}). Es muss dem Benutzer mit der ID ${process.getuid?.()} gehören.`);
  });
  return ziel;
}

/** Auch ein Link ins Leere zählt als vorhanden */
const vorhanden = (pfad: string): Promise<boolean> =>
  lstat(pfad).then(
    () => true,
    (fehler: NodeJS.ErrnoException) => {
      if (fehler.code === "ENOENT") return false;
      throw fehler;
    },
  );

async function nichtsVorhanden(ziel: string, namen: string[]): Promise<void> {
  for (const name of namen.flatMap((n) => [n, `${n}${VORLAEUFIG}`])) {
    if (await vorhanden(join(ziel, name)))
      throw new UserError(`${name} liegt schon in ${ziel}. Nimm ein leeres Verzeichnis; vorhandene Dateien bleiben unverändert.`);
  }
}

/** Dateien, die gerade entstehen. vorlaeufigeEntfernen() räumt sie bei einem Abbruch von außen weg, etwa mit Strg+C */
const vorlaeufige = new Set<string>();
export function vorlaeufigeEntfernen(): void {
  for (const pfad of vorlaeufige) rmSync(pfad, { force: true });
}

/** Schreibt eine neue Datei, die nur ihr Besitzer lesen darf, unter vorläufigem Namen und benennt sie um, wenn sie fertig ist */
async function dateiSchreiben(pfad: string, stuecke: AsyncIterable<Uint8Array> | Iterable<Uint8Array>): Promise<{ bytes: number; sha256: string }> {
  const vorlaeufig = `${pfad}${VORLAEUFIG}`;
  // wx: eine vorhandene Datei oder ein Link an dieser Stelle ist ein Fehler. Synchron, denn mit await käme ein Abbruch zwischen
  // Anlegen und Vormerken an, und die Datei bliebe liegen (#3844). Vorher vormerken hieße, eine fremde Datei zu löschen
  const datei = openSync(vorlaeufig, "wx", 0o600);
  vorlaeufige.add(vorlaeufig);
  try {
    const ergebnis = await fuellen(datei, stuecke).finally(() => promisify(close)(datei));
    if (await vorhanden(pfad)) throw new UserError(`${pfad} ist während des Exports entstanden und bleibt unverändert.`);
    await rename(vorlaeufig, pfad);
    return ergebnis;
  } catch (fehler) {
    await rm(vorlaeufig, { force: true });
    throw fehler;
  } finally {
    vorlaeufige.delete(vorlaeufig);
  }
}

async function fuellen(datei: number, stuecke: AsyncIterable<Uint8Array> | Iterable<Uint8Array>): Promise<{ bytes: number; sha256: string }> {
  const hash = createHash("sha256");
  for await (const stueck of stuecke) {
    hash.update(stueck);
    await promisify(appendFile)(datei, stueck);
  }
  // Danach löscht jemand vielleicht die Instanz: Die Datei soll auch einen Stromausfall überstehen
  await promisify(fsync)(datei);
  return { bytes: (await promisify(fstat)(datei)).size, sha256: hash.digest("hex") };
}
