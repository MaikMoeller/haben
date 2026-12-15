import { migrationen, type PullRequest } from "./regel.ts";

export type Datei = { path: string; changeType: string };
export type Kandidat = Pick<PullRequest, "number" | "headRefOid" | "isDraft" | "isCrossRepository" | "mergeable"> & {
  headRefName: string;
  baseRefName: string;
  files: Datei[];
};
type Stand = { oid: string; naechste: number };

export function nummern(text = ""): number[] {
  if (!text.trim()) return [];
  const liste = text.split(",").map((teil) => teil.trim());
  if (liste.some((nr) => !/^[1-9]\d*$/.test(nr) || !Number.isSafeInteger(Number(nr))) || new Set(liste).size !== liste.length)
    throw new Error("PR-Nummern einzeln und durch Kommas getrennt angeben, ohne Duplikate.");
  return liste.map(Number);
}

const vierstellig = (nr: number) => String(nr).padStart(4, "0");

function ziel(pr: Kandidat, alle: Kandidat[]) {
  if (pr.baseRefName === "main") return [];
  // Nur Branches im Zielrepository können hier die Basis bilden, auch solche ohne eigene Migration.
  const eltern = alle.filter((p) => !p.isCrossRepository && p.headRefName === pr.baseRefName && p.number !== pr.number);
  return [eltern.length === 1 ? `Wartet auf #${eltern[0]!.number}` : "Zielbranch prüfen"];
}

function eintrag(pr: Kandidat, alle: Kandidat[], folge: number[], pause: number[]) {
  const sql = new Set(migrationen(pr.files));
  if (!sql.size) return [];
  const neu = pr.files.filter((f) => sql.has(f.path) && f.changeType === "ADDED");
  const ids = neu
    .map((f) => f.path.match(/\/(\d{4})_/)?.[1])
    .filter((id) => id !== undefined)
    .sort();
  const gruende = [
    ...ziel(pr, alle),
    ...(pr.isDraft ? ["Entwurf"] : []),
    ...(pause.includes(pr.number) ? ["Pausiert"] : []),
    ...(folge.length && !folge.includes(pr.number) ? ["Nicht eingeordnet"] : []),
    ...(ids.length !== sql.size ? ["SQL-Änderung von Hand prüfen"] : []),
  ];
  return [{ pr, ids, gruende }];
}

type Eintrag = ReturnType<typeof eintrag>[number];

function hinweise({ pr, ids, gruende }: Eintrag, eintraege: Eintrag[], stand: Stand) {
  const liste = [...gruende];
  if (pr.isCrossRepository) liste.push("Fork");
  if (pr.mergeable === "CONFLICTING") liste.push("Mergekonflikt");
  else if (pr.mergeable !== "MERGEABLE") liste.push("Merge-Status offen");
  if (pr.baseRefName === "main" && ids.length) {
    if (Number(ids[0]) < stand.naechste) liste.push("Nummer auf main belegt");
    else if (ids.some((id, i) => Number(id) !== stand.naechste + i)) liste.push(`Nummern ab ${vierstellig(stand.naechste)} prüfen`);
    for (const id of new Set(ids)) {
      const andere = eintraege.filter((e) => e.pr.baseRefName === "main" && e.pr.number !== pr.number && e.ids.includes(id));
      if (andere.length) liste.push(`${id} auch in ${andere.map((e) => `#${e.pr.number}`).join(", ")}`);
    }
  }
  return liste;
}

// Reine Momentaufnahme. Ein Konflikt ändert die Reihenfolge nicht, auch beim nächsten Aufruf.
export function warteschlange(alle: Kandidat[], stand: Stand, folge: number[] = [], pause: number[] = []) {
  const eintraege = alle.flatMap((pr) => eintrag(pr, alle, folge, pause)).sort((a, b) => a.pr.number - b.pr.number);
  const { geordnet = [], ohnePlatz = [] } = Object.groupBy(eintraege, (e) => (e.gruende.length ? "ohnePlatz" : "geordnet"));
  if (folge.length) geordnet.sort((a, b) => folge.indexOf(a.pr.number) - folge.indexOf(b.pr.number));
  return [...geordnet, ...ohnePlatz].map((e, i) => {
    const platz = e.gruende.length ? null : i + 1;
    const meldungen = hinweise(e, eintraege, stand);
    if (platz && i > 0) meldungen.unshift(`Wartet auf #${geordnet[i - 1]!.pr.number}`);
    return { nr: e.pr.number, platz, head: e.pr.headRefOid.slice(0, 9), ids: e.ids, hinweise: meldungen };
  });
}

export function bericht(alle: Kandidat[], stand: Stand, folge: number[] = [], pause: number[] = []) {
  const plan = warteschlange(alle, stand, folge, pause);
  const fehlt = [...new Set([...folge, ...pause])].filter((nr) => !plan.some((p) => p.nr === nr));
  const ausgabe = [
    "## Migrationswarteschlange",
    "",
    `Beobachtungsmodus auf main (${stand.oid.slice(0, 9)}). Nächste Nummer **${vierstellig(stand.naechste)}**. ${folge.length ? "Eigene Reihenfolge" : "Vorschlag nach PR-Nummer"}. Keine Freigabe oder automatische Änderung.`,
    "",
  ];
  if (fehlt.length) ausgabe.push(`Kein offener PR mit SQL-Migration für ${fehlt.map((nr) => `#${nr}`).join(", ")}.`, "");
  if (!plan.length) return [...ausgabe, "Keine offenen PRs mit SQL-Migration."].join("\n");
  ausgabe.push("| Platz | PR | Commit | Neue Nummern | Hinweise |", "| ---: | --- | --- | --- | --- |");
  for (const p of plan) {
    const link = `[#${p.nr}](https://github.com/Speicherstadt/haben/pull/${p.nr})`;
    ausgabe.push(`| ${p.platz ?? "–"} | ${link} | ${p.head} | ${p.ids.join(", ") || "–"} | ${p.hinweise.join(" · ") || "–"} |`);
  }
  return ausgabe.join("\n");
}
