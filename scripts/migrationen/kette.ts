import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { anfang, DRIZZLE, type Eintrag, JOURNAL, journalDatei, snapshot, stand } from "./regel.ts";

const dateien = (eintraege: Eintrag[]) => eintraege.flatMap(({ tag }) => [`${DRIZZLE}/${tag}.sql`, snapshot(tag)]);

function zuordnung(cwd: string, eintraege: Eintrag[]) {
  const erwartet = new Set([JOURNAL, ...dateien(eintraege)]);
  for (const dir of [DRIZZLE, `${DRIZZLE}/meta`]) {
    if (!lstatSync(join(cwd, dir)).isDirectory()) throw new Error(`${dir} ist kein Verzeichnis`);
    for (const eintrag of readdirSync(join(cwd, dir), { withFileTypes: true })) {
      const pfad = `${dir}/${eintrag.name}`;
      if (pfad === `${DRIZZLE}/meta` && eintrag.isDirectory()) continue;
      if (!eintrag.isFile() || !erwartet.delete(pfad)) throw new Error(`${pfad} ist keinem Journaleintrag zugeordnet`);
    }
  }
  for (const pfad of erwartet) throw new Error(`${pfad} fehlt`);
}

// Git vergleicht hier die Bytes auf der Platte, auch vor git add und ohne Zeilenenden-Filter.
function unveraendert(cwd: string, basis: string, alt: Eintrag[]) {
  const pfade = dateien(alt);
  const baum = execFileSync("git", ["ls-tree", "-r", "-z", "--format=%(path)%x09%(objectname)", basis, "--", DRIZZLE], { cwd, encoding: "utf8" });
  const blobs = new Map(
    baum
      .split("\0")
      .filter(Boolean)
      .map((zeile) => zeile.split("\t") as [string, string]),
  );
  blobs.delete(JOURNAL);
  const hashes = execFileSync("git", ["hash-object", "--no-filters", "--stdin-paths"], { cwd, encoding: "utf8", input: `${pfade.join("\n")}\n` })
    .trim()
    .split("\n");
  for (const [i, pfad] of pfade.entries()) {
    if (!blobs.has(pfad)) throw new Error(`${pfad} fehlt im Zielbranch`);
    if (hashes[i] !== blobs.get(pfad)) throw new Error(`${pfad} wurde geändert`);
    blobs.delete(pfad);
  }
  for (const pfad of blobs.keys()) throw new Error(`${pfad} ist im Zielbranch keinem Journaleintrag zugeordnet`);
}

function snapshots(lesen: (pfad: string) => string, eintraege: Eintrag[]) {
  const start = "00000000-0000-0000-0000-000000000000";
  const ids = new Set([start]);
  eintraege.reduce((vorgaenger, { tag }) => {
    const { id, prevId } = stand(lesen, tag);
    if (prevId !== vorgaenger) throw new Error(`${snapshot(tag)}: Falscher Vorgänger für ${tag}, erwartet ${vorgaenger}`);
    if (ids.has(id)) throw new Error(`${snapshot(tag)}: Doppelte Snapshot-ID ${id}`);
    ids.add(id);
    return id;
  }, start);
}

export function kette(ziel: string, cwd = process.cwd()) {
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  const basis = git("rev-parse", "--verify", "--end-of-options", `${ziel}^{commit}`).trim();
  const vorher = git("show", `${basis}:${JOURNAL}`);
  const lesen = (pfad: string) => readFileSync(join(cwd, pfad), "utf8");
  if (!lstatSync(join(cwd, JOURNAL), { throwIfNoEntry: false })?.isFile()) throw new Error(`${JOURNAL} fehlt`);
  const { entries: alt, kopf } = journalDatei(() => vorher);
  const { entries: eintraege, kopf: aktuell } = journalDatei(lesen);
  const neu = anfang(alt, eintraege);
  if (!isDeepStrictEqual(kopf, aktuell)) throw new Error(`${JOURNAL}: Journalkopf geändert`);
  for (const e of eintraege) {
    if (e.version !== kopf.version || typeof e.breakpoints !== "boolean") throw new Error(`${JOURNAL}: Ungültiges Format bei ${e.tag}`);
  }
  zuordnung(cwd, eintraege);
  unveraendert(cwd, basis, alt);
  snapshots(lesen, eintraege);
  return { vorher, alt, eintraege, neu, basis };
}
