import { describe, expect, it } from "vitest";
import { migrationsstand } from "./migrationsstand.ts";
import { bericht } from "./warteschlange.ts";

const initial = { text: JSON.stringify({ entries: [{ idx: 0, tag: "0000_start", when: 1 }] }) };
const doku = { path: "docs/a.md", changeType: "MODIFIED" };
const sql = { path: "apps/web/drizzle/0001_neu.sql", changeType: "ADDED" };
const pr = {
  number: 42,
  headRefOid: "a".repeat(40),
  baseRefName: "main",
  headRefName: "thema",
  isDraft: false,
  isCrossRepository: false,
  changedFiles: 2,
  files: { nodes: [doku] },
  mergeable: "MERGEABLE",
};
const seite = (nr: number, oid = "main1") => ({
  ref: { target: { oid, file: { object: initial } } },
  pullRequests: { totalCount: 2, nodes: [{ ...pr, number: nr, changedFiles: nr === 42 ? 2 : 1 }] },
});
const dateiseite = (datei: typeof sql, headRefOid = pr.headRefOid) => ({
  pullRequest: { ...pr, headRefOid, files: { nodes: [datei] } },
});

describe("GitHub-Stand für die Migrationswarteschlange", () => {
  it("findet Migrationen jenseits der ersten PR- und Dateiseite und liest main aus derselben Abfrage", () => {
    const { prs, stand } = migrationsstand((query, nr) => {
      expect(query).toMatch(/^query\(/);
      if (!nr) return [seite(1), seite(42)];
      expect(nr).toBe(42);
      return [dateiseite(doku), dateiseite(sql)];
    });
    expect(stand).toEqual({ oid: "main1", naechste: 1 });
    expect(bericht(prs, stand)).toContain("#42");
  });

  it("bricht bei einem geänderten Zielstand, doppelten PRs und fehlenden Seiten ab", () => {
    for (const daten of [[seite(1), seite(42, "main2")], [seite(1), seite(1)], [seite(1)]])
      expect(() => migrationsstand(() => daten)).toThrow("erneut starten");
  });

  it("liefert bei abgebrochener Abfrage keinen Teilplan und beginnt beim Wiederanlauf von vorn", () => {
    const laden = (_query: string, nr?: number) => {
      if (nr) throw new Error("Verbindung unterbrochen");
      return [seite(1), seite(42)];
    };
    expect(() => migrationsstand(laden)).toThrow("Verbindung unterbrochen");
    const neu = migrationsstand((_, nr) => (nr ? [dateiseite(doku), dateiseite(sql)] : [seite(1), seite(42)]));
    expect(neu.prs.map((p) => p.number)).toEqual([1, 42]);
  });

  it("verwirft eine umgestellte Basis bei unverändertem PR-Commit", () => {
    const neu = { pullRequest: { ...dateiseite(sql).pullRequest, baseRefName: "zweig-17" } };
    expect(() => migrationsstand((_, nr) => (nr ? [dateiseite(doku), neu] : [seite(1), seite(42)]))).toThrow("PR #42");
  });

  it("verwirft unvollständige, doppelte oder während der Abfrage geänderte Dateilisten", () => {
    for (const daten of [[dateiseite(doku)], [dateiseite(doku), dateiseite(doku)], [dateiseite(doku), dateiseite(sql, "neu")]])
      expect(() => migrationsstand((_, nr) => (nr ? daten : [seite(1), seite(42)]))).toThrow("PR #42");
  });
});
