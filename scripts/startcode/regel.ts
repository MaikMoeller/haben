/*
 * Code, den jede Seite beim ersten Aufruf lädt: der Einstieg im Browser, der Router, den er nachlädt, und alles, was beide
 * fest importieren. Der Router enthält von jeder Seite `loader`, `beforeLoad`, `validateSearch`, `loaderDeps` und `head`. Zieht eins davon
 * eine Konstante aus einer Datei mit Komponenten, lädt auch die Anmeldung diese Komponenten samt allem, was sie importieren.
 */

/** Grenze in KB (brotli). Reicht sie nicht mehr, erst die Ursache suchen (Kommentar oben), dann hier anheben */
export const GRENZE_KB = 280;

const FEST = /(?:\bfrom|\bimport)\s*["'`]\.\/([^"'`]+\.js)["'`]/g;
const NACHGELADEN = /\bimport\(\s*["'`]\.\/([^"'`]+\.js)["'`]/g;

const treffer = (code: string, muster: RegExp) => [...code.matchAll(muster)].map((m) => m[1]!);

/** Der Einstieg aus dem Manifest des Servers (`/assets/index-….js`), ohne Pfad */
export const einstieg = (manifest: string): string | undefined => manifest.match(/\bsrc: "\/assets\/([^"]+\.js)"/)?.[1];

/** Dateien, die ein Aufruf immer lädt; `lies` gibt den Code einer Datei unter `assets/` */
export function startDateien(start: string, lies: (datei: string) => string): string[] {
  const dateien = new Set([start, ...treffer(lies(start), NACHGELADEN)]);
  // Ein Set läuft auch über Einträge, die während der Schleife dazukommen
  for (const datei of dateien) for (const naechste of treffer(lies(datei), FEST)) dateien.add(naechste);
  return [...dateien];
}
