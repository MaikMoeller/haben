import { parseSync, Visitor } from "oxc-parser";

/*
 * Regel: docs/mitwirken.md, Automatische Prüfungen der Regeln (#701, #2880). Auffällig ist, was ein Jahr selbst rechnet:
 * eine Jahresgrenze aus einem Jahr (`${jahr}-01-01`, `jahr + "-12-31"`, auch mit Uhrzeit), das Jahr aus einem Datum
 * (`.slice(0, 4)` auf jedem Text, `getFullYear()`) und SQL mit `extract(year …)` oder `date_part('year', …)` in einem
 * Template oder einer Zeichenkette. Kommentare und feste Tage wie "2026-12-31" zählen nicht. Die heutigen Stellen stehen
 * in altstellen.json, je Datei die Stelle mit ihrer Anzahl, wie bei scripts/raster; ein Fehler ist eine Stelle, die in
 * ihrer Datei öfter vorkommt als erlaubt.
 */

export type Fund = { zeile: number; stelle: string };
/** Datei → Stelle → Anzahl */
export type Erlaubt = Record<string, Record<string, number>>;
export type Meldung = { file: string; message: string };

type Knoten = {
  type: string;
  start: number;
  end: number;
  value?: unknown;
  operator?: string;
  name?: string;
  left?: Knoten;
  right?: Knoten;
  callee?: Knoten;
  property?: Knoten;
  arguments?: Knoten[];
  quasis?: { start: number; value: { raw: string } }[];
  expressions?: Knoten[];
};

/** Eine Jahresgrenze am Anfang eines Textes, danach eine Uhrzeit oder kein weiteres Zeichen eines Datums oder Wortes */
const GRENZE = /^-(01-01|12-31)(?=T|[^\w-]|$)/;
const SQL_JAHR = /extract\s*\(\s*'?year'?\s+from\s+|date_part\s*\(\s*'year'\s*,\s*/gi;
const JAHR_AUS_DATUM = new Set(["getFullYear", "getUTCFullYear"]);

const zahl = (knoten: Knoten | undefined, wert: number) => knoten?.type === "Literal" && knoten.value === wert;

/** Stelle der Klammer, die die erste öffnende Klammer im Text schließt, sonst -1 */
function passendeKlammer(text: string): number {
  const start = text.indexOf("(");
  if (start < 0) return -1;
  return [...text.slice(start).matchAll(/[()]/g)].reduce(
    (zustand, match) => {
      if (zustand.gefunden >= 0) return zustand;
      const tiefe = zustand.tiefe + (match[0] === "(" ? 1 : -1);
      return tiefe === 0 ? { tiefe, gefunden: start + match.index } : { tiefe, gefunden: -1 };
    },
    { tiefe: 0, gefunden: -1 },
  ).gefunden;
}

/** SQL-Aufrufe in einem Textstück bis zu ihrer schließenden Klammer; endet das Stück vorher, mit dem folgenden Ausdruck */
function sqlStellen(text: string, start: number, folgt?: { ausdruck: string; rest: string }): { pos: number; stelle: string }[] {
  return [...text.matchAll(SQL_JAHR)].map((match) => {
    const ab = text.slice(match.index);
    const zu = passendeKlammer(ab);
    if (zu >= 0) return { pos: start + match.index, stelle: ab.slice(0, zu + 1) };
    const stelle = folgt?.rest.startsWith(")") ? `${ab}\${${folgt.ausdruck}})` : ab.trimEnd();
    return { pos: start + match.index, stelle };
  });
}

/** Text eines Strings oder eines Templates ohne Ausdruck, sonst undefined */
function festerText(knoten: Knoten | undefined): string | undefined {
  if (knoten?.type === "Literal") return typeof knoten.value === "string" ? knoten.value : undefined;
  if (knoten?.type === "TemplateLiteral" && knoten.expressions?.length === 0) return knoten.quasis?.[0]?.value.raw;
  return undefined;
}

/** Ohne lesbaren Code fände die Prüfung zu wenig; sie bricht deshalb ab */
function programm(datei: string, code: string) {
  const { program, errors } = parseSync(datei, code);
  if (errors.length > 0) throw new Error(`${datei}: ${errors[0]!.message}`);
  return program;
}

/** Stellen, die ein Jahr selbst rechnen, in der Reihenfolge im Code */
export function jahresStellen(code: string, datei = "stelle.tsx"): Fund[] {
  const funde: { pos: number; stelle: string }[] = [];
  const quelle = (knoten: Knoten) => code.slice(knoten.start, knoten.end);
  const erfasst = new Set<number>();
  new Visitor({
    CallExpression: (node) => {
      const knoten = node as unknown as Knoten;
      const name = knoten.callee?.type === "MemberExpression" ? knoten.callee.property?.name : undefined;
      const slice04 = name === "slice" && knoten.arguments?.length === 2 && zahl(knoten.arguments[0], 0) && zahl(knoten.arguments[1], 4);
      if (slice04 || (name && JAHR_AUS_DATUM.has(name) && knoten.arguments?.length === 0)) funde.push({ pos: knoten.start, stelle: quelle(knoten) });
    },
    BinaryExpression: (node) => {
      const knoten = node as unknown as Knoten;
      const rechts = knoten.right;
      const text = festerText(rechts);
      if (knoten.operator !== "+" || !rechts || text === undefined || !GRENZE.test(text)) return;
      erfasst.add(rechts.start);
      funde.push({ pos: knoten.start, stelle: quelle(knoten) });
    },
    Literal: (node) => {
      const knoten = node as unknown as Knoten;
      if (typeof knoten.value !== "string") return;
      if (GRENZE.test(knoten.value) && !erfasst.has(knoten.start)) funde.push({ pos: knoten.start, stelle: quelle(knoten) });
      funde.push(...sqlStellen(knoten.value, knoten.start + 1));
    },
    TemplateLiteral: (node) => {
      const knoten = node as unknown as Knoten;
      const quasis = knoten.quasis ?? [];
      const ausdruecke = knoten.expressions ?? [];
      quasis.forEach((quasi, i) => {
        const vorher = ausdruecke[i - 1];
        const grenze = vorher ? GRENZE.exec(quasi.value.raw) : null;
        if (vorher && grenze) funde.push({ pos: vorher.start, stelle: `\`\${${quelle(vorher)}}${grenze[0]}\`` });
        const naechster = ausdruecke[i];
        const folgt = naechster ? { ausdruck: quelle(naechster), rest: quasis[i + 1]?.value.raw ?? "" } : undefined;
        funde.push(...sqlStellen(quasi.value.raw, quasi.start, folgt));
      });
    },
  }).visit(programm(datei, code));
  return funde.sort((a, b) => a.pos - b.pos).map(({ pos, stelle }) => ({ zeile: code.slice(0, pos).split("\n").length, stelle: stelle.replace(/\s+/g, " ") }));
}

function zaehle(funde: Fund[]): Record<string, number> {
  const anzahl: Record<string, number> = {};
  for (const { stelle } of funde) anzahl[stelle] = (anzahl[stelle] ?? 0) + 1;
  return anzahl;
}

/** Fehler: Stellen, die in einer Datei öfter vorkommen, als altstellen.json erlaubt */
export function neueStellen(funde: Record<string, Fund[]>, erlaubt: Erlaubt): Meldung[] {
  return Object.entries(funde).flatMap(([datei, liste]) => {
    const anzahl = zaehle(liste);
    return liste
      .filter(({ stelle }) => (anzahl[stelle] ?? 0) > (erlaubt[datei]?.[stelle] ?? 0))
      .map(({ zeile, stelle }) => ({
        file: `${datei}:${zeile}`,
        message: `\`${stelle}\` rechnet ein Jahr selbst (${anzahl[stelle]}× in der Datei, erlaubt ${erlaubt[datei]?.[stelle] ?? 0}): über \`kalenderjahr\` oder die Funktionen in packages/core/src/wirtschaftsjahr.ts (#701).`,
      }));
  });
}

/** Hinweis: Einträge in altstellen.json, die seltener oder nicht mehr vorkommen */
export function geraeumteStellen(funde: Record<string, Fund[]>, erlaubt: Erlaubt): Meldung[] {
  return Object.entries(erlaubt).flatMap(([datei, stellen]) => {
    const anzahl = zaehle(funde[datei] ?? []);
    return Object.entries(stellen)
      .filter(([stelle, n]) => (anzahl[stelle] ?? 0) < n)
      .map(([stelle, n]) => ({
        file: datei,
        message: `\`${stelle}\` noch ${anzahl[stelle] ?? 0}× statt ${n}×: kann mit \`bun scripts/jahresbezug/pruefen.ts --aufraeumen\` aus altstellen.json.`,
      }));
  });
}

const sortiert = <T>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b))) as Record<string, T>;

/** Liste nach --erfassen (alles, was es gibt) oder --aufraeumen (höchstens die bisherige Anzahl), sortiert */
export function stellenListe(funde: Record<string, Fund[]>, bisher?: Erlaubt): Erlaubt {
  const eintraege = Object.entries(funde).flatMap(([datei, liste]) => {
    const anzahl = Object.entries(zaehle(liste))
      .map(([stelle, n]) => [stelle, bisher ? Math.min(n, bisher[datei]?.[stelle] ?? 0) : n] as const)
      .filter(([, n]) => n > 0);
    return anzahl.length > 0 ? [[datei, sortiert(Object.fromEntries(anzahl))] as const] : [];
  });
  return sortiert(Object.fromEntries(eintraege));
}
