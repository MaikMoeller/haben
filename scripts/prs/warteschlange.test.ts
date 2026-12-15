import { describe, expect, it } from "vitest";
import { bericht, type Kandidat, nummern, warteschlange } from "./warteschlange.ts";

const datei = (nr: string) => ({ path: `apps/web/drizzle/${nr}_beispiel.sql`, changeType: "ADDED" });
const pr = (number: number, patch: Partial<Kandidat> = {}): Kandidat => ({
  number,
  headRefName: `zweig-${number}`,
  headRefOid: "a".repeat(40),
  baseRefName: "main",
  isCrossRepository: false,
  isDraft: false,
  mergeable: "MERGEABLE",
  files: [datei("0492")],
  ...patch,
});
const a = pr(12);
const b = pr(15);
const stand = { oid: "b".repeat(40), naechste: 492 };

describe("Migrationswarteschlange im Beobachtungsmodus", () => {
  it("zeigt beide Konkurrenten, überspringt PRs ohne Migration und gibt nur dem ersten Platz eins", () => {
    const plan = warteschlange([b, pr(2, { files: [{ path: "docs/a.md", changeType: "ADDED" }] }), a], stand);
    expect(plan.map((p) => [p.nr, p.platz])).toEqual([
      [12, 1],
      [15, 2],
    ]);
    expect(plan[0]!.hinweise.join(" ")).toContain("#15");
    expect(plan[1]!.hinweise.join(" ")).toContain("Wartet auf #12");
  });

  it("berechnet bei Abbruch und Wiederanlauf dieselben Plätze, nach Merge die neue Nummer", () => {
    const vorher = warteschlange([a, b], stand);
    expect(warteschlange([b, a], stand)).toEqual(vorher);
    const danach = warteschlange([b], { ...stand, naechste: 493 });
    expect(danach[0]!.platz).toBe(1);
    expect(danach[0]!.hinweise.join(" ")).toContain("auf main belegt");
  });

  it("hält bei Konflikt den ersten Platz frei von Überholern, bis jemand bewusst umordnet oder pausiert", () => {
    const konflikt = { ...a, mergeable: "CONFLICTING" };
    expect(warteschlange([konflikt, b], stand)[0]!.hinweise).toContain("Mergekonflikt");
    expect(warteschlange([konflikt, b], stand, [15, 12]).map((p) => p.nr)).toEqual([15, 12]);
    const plan = warteschlange([konflikt, b], stand, [12, 15], [12]);
    expect(plan[0]).toMatchObject({ nr: 15, platz: 1 });
    expect(plan[1]!.hinweise).toContain("Pausiert");
    expect(warteschlange([a, b], stand, [15])[1]!.hinweise).toContain("Nicht eingeordnet");
  });

  it("erkennt den Vorgänger auch ohne eigene Migration, aber keinen gleichnamigen Fork", () => {
    const kind = pr(40, { baseRefName: "zweig-12" });
    const fremd = pr(9, { isCrossRepository: true, headRefName: "zweig-12", files: [] });
    const [zeile] = warteschlange([fremd, kind, { ...a, files: [] }], stand);
    expect(zeile).toMatchObject({ nr: 40, platz: null, hinweise: ["Wartet auf #12"] });
    expect(warteschlange([fremd, kind], stand)[0]!.hinweise).toContain("Zielbranch prüfen");
  });

  it("zeigt Entwürfe, Forks und unbekannten Merge-Status, ohne eine Freigabe abzuleiten", () => {
    const plan = warteschlange([pr(5, { isDraft: true }), pr(8, { isCrossRepository: true, mergeable: "UNKNOWN" })], stand);
    expect(plan[0]!.hinweise).toEqual(expect.arrayContaining(["Fork", "Merge-Status offen"]));
    expect(plan[1]).toMatchObject({ nr: 5, platz: null });
    expect(plan[1]!.hinweise).toContain("Entwurf");
  });

  it("zeigt Kollisionen auch im zweiten Schritt und kennzeichnet Eingriffe in vorhandene SQL-Dateien", () => {
    const plan = warteschlange(
      [pr(1, { files: [datei("0492"), datei("0493")] }), pr(2, { files: [datei("0493")] }), pr(3, { files: [{ ...datei("0491"), changeType: "MODIFIED" }] })],
      stand,
    );
    expect(plan[0]!.hinweise.join(" ")).toContain("0493");
    expect(plan[1]!.hinweise.join(" ")).toContain("0492");
    expect(plan[2]!.platz).toBeNull();
    expect(plan[2]!.hinweise.join(" ")).toContain("SQL");
  });

  it("übernimmt keine fremden Dateinamen oder Branches in die Zusammenfassung", () => {
    const tabelle = bericht([pr(9, { baseRefName: "unbekannt|<b>", files: [datei("0456_@alle")] })], stand);
    expect(tabelle).toContain("0456");
    expect(tabelle).not.toMatch(/@alle|unbekannt|<b>/);
    expect(bericht([], stand)).toContain("Keine offenen");
  });

  it("meldet fehlende PRs aus Reihenfolge und Pause nur einmal", () => {
    expect(bericht([a], stand, [12, 72], [72, 81])).toContain("Kein offener PR mit SQL-Migration für #72, #81.");
  });

  it("prüft die Nummernlisten vor dem Lauf", () => {
    expect(nummern("15, 12")).toEqual([15, 12]);
    expect(nummern("")).toEqual([]);
    for (const wert of ["ein PR", "0", "12,12", "1,,2", "1.5", "1e2", "9007199254740993"]) expect(() => nummern(wert)).toThrow();
  });
});
