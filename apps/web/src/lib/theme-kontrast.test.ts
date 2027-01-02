import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { THEMES } from "./theme.ts";

/**
 * Farbkontraste aller Themes direkt an den Farb-Tokens in styles.css, nach der Formel aus WCAG 2.2 (relative
 * Leuchtdichte, Erfolgskriterium 1.4.3: 4,5 : 1 für Text, 1.4.11: 3 : 1 für Bedienelemente). axe prüft im Browser nur das Standard-Theme Wald
 * (e2e/barrierefreiheit.spec.ts); die übrigen Farben unterscheiden sich nur in diesen Tokens.
 */

const ohneKommentare = readFileSync(new URL("../styles.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const ohneEinzug = (text: string) => text.replace(/^[ \t]+/gm, "");
const css = ohneEinzug(ohneKommentare);
/**
 * Nur der Inhalt von `@layer tokens`: Alle Design-Variablen stehen dort (DESIGN.md › Farben und Themes). Ein Block daneben
 * gewänne gegen die Ebene, auch gegen den dunklen Modus, und die Reihenfolge in `tokens` stimmte nicht mehr
 */
const ebene = ohneEinzug([...ohneKommentare.matchAll(/^@layer tokens \{(\n[\s\S]*?\n)\}/gm)].map((m) => m[1]).join(""));
const FARBEN = THEMES.map((theme) => theme.id);

/** Die Deklarationen des ersten Blocks mit genau diesem Selektor am Zeilenanfang, Farb-Tokens wie Eigenschaften */
function block(selektor: string, quelle = css): Record<string, string> {
  const start = quelle.indexOf(`\n${selektor} {`);
  if (start < 0) throw new Error(`${selektor} fehlt in ${quelle === ebene ? "@layer tokens von " : ""}styles.css`);
  const offen = quelle.indexOf("{", start) + 1;
  const text = quelle.slice(offen, quelle.indexOf("}", offen));
  return Object.fromEntries([...text.matchAll(/([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

/** Gesperrte Felder sehen überall gleich aus, gebucht wie kurz beim Speichern (DESIGN.md › Felder) */
const GESPERRTE_FELDER =
  ".field input:disabled, select:disabled, textarea:disabled, .combobox input:disabled, .month-picker-trigger:disabled, .select-button:disabled, .line-row input:disabled, .line-row .line-detail:disabled, .zeilen-feld:disabled, .kz-row input:disabled";

/** Ein Feld mit Fehler trägt überall denselben Rahmen, gleich welches Bauteil (DESIGN.md › Felder, #2917) */
const FELDER_MIT_FEHLER =
  '.field input[aria-invalid="true"], select[aria-invalid="true"], textarea[aria-invalid="true"], .combobox input[aria-invalid="true"], .month-picker-trigger[aria-invalid="true"], .select-button[aria-invalid="true"], .line-row input[aria-invalid="true"], .line-row .line-detail[aria-invalid="true"], .zeilen-feld[aria-invalid="true"], .kz-row input[aria-invalid="true"]';

/** Fokusring der Felder auf ihrem eigenen Rahmen (DESIGN.md › Knöpfe); die aufgeklappte Select trägt ihn auch ohne Fokus */
const FELDER_MIT_FOKUS =
  '.field input:focus-visible, select:focus-visible, textarea:focus-visible, .combobox input:focus-visible, .month-picker-trigger:focus-visible, .select-button:focus-visible, .line-row input:focus-visible, .line-row .line-detail:focus-visible, .zeilen-feld:focus-visible, .kz-row input:focus-visible, .select-button[aria-expanded="true"]';

const FARBNAMEN: Record<string, string> = { black: "#000000", white: "#ffffff" };

/**
 * Tokens einer Farbe in einem Modus, in der Reihenfolge der Kaskade, var() und color-mix() aufgelöst; `eigene` steht wie
 * das CSS eines Betreibers ohne Ebene über allen
 */
function tokens(farbe: (typeof FARBEN)[number], dunkel: boolean, eigene: Record<string, string> = {}): Record<string, string> {
  const t: Record<string, string> = {
    ...block(":root", ebene),
    ...(farbe === "wald" ? {} : block(`[data-theme="${farbe}"]`, ebene)),
    ...(dunkel ? block('[data-mode="dark"]', ebene) : {}),
    ...(dunkel && farbe !== "wald" ? block(`[data-theme="${farbe}"][data-mode="dark"]`, ebene) : {}),
    ...eigene,
  };
  const aufloesen = (wert: string, tiefe = 0): string => {
    const ref = wert.match(/^var\((--[\w-]+)\)$/);
    if (ref && tiefe < 5) return aufloesen(t[ref[1]!] ?? "", tiefe + 1);
    const mix = wert.match(/^color-mix\(in srgb, (\S+) (\d+)%, (\S+)\)$/);
    if (!mix) return FARBNAMEN[wert] ?? wert;
    return mischen(aufloesen(mix[1]!, tiefe + 1), aufloesen(mix[3]!, tiefe + 1), Number(mix[2]) / 100);
  };
  return Object.fromEntries(Object.entries(t).map(([name, wert]) => [name, aufloesen(wert)]));
}

function leuchtdichte(hex: string): number {
  const h = hex.replace("#", "");
  const voll = h.length === 3 ? [...h].map((z) => z + z).join("") : h;
  if (!/^[0-9a-f]{6}$/i.test(voll)) throw new Error(`keine Farbe: ${hex}`);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = Number.parseInt(voll.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** Schrift mit Deckkraft über ihrer Fläche gemischt, wie der Browser sie malt */
function mischen(schrift: string, flaeche: string, deckkraft: number): string {
  const kanal = (hex: string, i: number) => Number.parseInt(hex.replace("#", "").slice(i, i + 2), 16);
  return `#${[0, 2, 4]
    .map((i) =>
      Math.round(kanal(schrift, i) * deckkraft + kanal(flaeche, i) * (1 - deckkraft))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function kontrast(a: string, b: string): number {
  const [hell, dunkel] = [leuchtdichte(a), leuchtdichte(b)].sort((x, y) => y - x);
  return (hell! + 0.05) / (dunkel! + 0.05);
}

/** Paare (Vordergrund → Flächen) unter der Grenze; verglichen wird ungerundet wie in WCAG, gerundet nur für die Meldung */
function unterGrenze(t: Record<string, string>, paare: [string, string[]][], grenze: number) {
  return paare.flatMap(([vorne, flaechen]) =>
    flaechen
      .map((flaeche) => ({ paar: `${vorne} auf ${flaeche}`, wert: kontrast(t[vorne]!, t[flaeche]!) }))
      .filter(({ wert }) => wert < grenze)
      .map(({ paar, wert }) => ({ paar, wert: Math.round(wert * 1000) / 1000 })),
  );
}

const FLAECHEN = ["--background-color", "--surface"];
/** Schrift → Flächen, auf denen sie steht; jedes Paar braucht 4,5 : 1 */
const PAARE: [string, string[]][] = [
  // --surface-hover: Filter-Chip unter dem Zeiger
  ["--text", [...FLAECHEN, "--accent-surface", "--accent-surface-subtle", "--surface-hover"]],
  // --accent-surface: Nebentexte der gewählten Kontokachel
  ["--text-subtle", [...FLAECHEN, "--accent-surface"]],
  ["--link", FLAECHEN],
  ["--link-hover", FLAECHEN],
  ["--accent-text", [...FLAECHEN, "--accent-surface", "--accent-surface-subtle"]],
  ["--accent-contrast", ["--accent", "--accent-hover"]],
  ["--nav-text", ["--nav-background-color", "--nav-surface"]],
  ["--nav-text-strong", ["--nav-background-color", "--nav-surface"]],
  ["--warning-text", [...FLAECHEN, "--warning-surface"]],
  ["--info", [...FLAECHEN, "--info-surface"]],
  ["--danger", [...FLAECHEN, "--danger-surface"]],
];

describe("Farbkontraste der Themes (WCAG 1.4.3)", () => {
  for (const farbe of FARBEN)
    for (const dunkel of [false, true])
      it(`${farbe}${dunkel ? " dunkel" : ""}: Schrift auf ihren Flächen mindestens 4,5 : 1`, () => {
        const t = tokens(farbe, dunkel);
        const zuWenig = unterGrenze(t, PAARE, 4.5);
        // Gruppennamen, Rolle und Version der Navigation tragen opacity 0.7 (.nav-group-label, .nav-user-meta)
        const blass = kontrast(mischen(t["--nav-text"]!, t["--nav-background-color"]!, 0.7), t["--nav-background-color"]!);
        expect(zuWenig).toEqual([]);
        expect(blass, "--nav-text mit 0.7 auf --nav-background-color").toBeGreaterThanOrEqual(4.5);
      });

  // Das Beispiel der Anleitung setzt nur --accent und --accent-contrast, die Töne folgen in jedem Theme (#4540)
  const beispiel = readFileSync(new URL("../../../../docs/installation-marke.md", import.meta.url), "utf8").match(/```css\n([\s\S]*?)```/)![1]!;
  for (const farbe of FARBEN)
    for (const dunkel of [false, true])
      it(`${farbe}${dunkel ? " dunkel" : ""}: eigener Akzent aus der Anleitung mit seinen Tönen mindestens 4,5 : 1`, () => {
        const eigene = block(`:root[data-mode="${dunkel ? "dark" : "light"}"]`, `\n${ohneEinzug(beispiel)}`);
        expect(Object.keys(eigene)).toEqual(["--accent", "--accent-contrast"]);
        const t = tokens(farbe, dunkel, eigene);
        const abWerk = tokens(farbe, dunkel);
        for (const ton of ["--accent-hover", "--accent-text", "--accent-surface", "--accent-surface-subtle"]) expect(t[ton], ton).not.toBe(abWerk[ton]);
        expect(unterGrenze(t, PAARE, 4.5)).toEqual([]);
      });

  // Die Schwellen der Anleitung (docs/installation-marke.md › Farben und Rundungen), über ein Raster aller Farben: Wer sie
  // mit seinem Akzent einhält, braucht keinen eigenen Ton
  const STUFEN = [0, 36, 73, 109, 146, 182, 219, 255].map((wert) => wert.toString(16).padStart(2, "0"));
  const RASTER = STUFEN.flatMap((r) => STUFEN.flatMap((g) => STUFEN.map((b) => `#${r}${g}${b}`)));
  for (const farbe of FARBEN) {
    it(`${farbe}: jeder Akzent mit mindestens 5 : 1 gegen Weiß hält mit seinen Tönen 4,5 : 1`, () => {
      const akzente = RASTER.filter((akzent) => kontrast("#ffffff", akzent) >= 5);
      expect(akzente.length).toBeGreaterThan(100);
      const zuBlass = akzente.flatMap((akzent) => unterGrenze(tokens(farbe, false, { "--accent": akzent, "--accent-contrast": "#ffffff" }), PAARE, 4.5));
      expect(zuBlass).toEqual([]);
    });
    it(`${farbe} dunkel: jeder Akzent mit 4,5 bis 11 : 1 gegen #111113 hält mit seinen Tönen 4,5 : 1`, () => {
      const akzente = RASTER.filter((akzent) => kontrast("#111113", akzent) >= 4.5 && kontrast("#111113", akzent) <= 11);
      expect(akzente.length).toBeGreaterThan(100);
      const zuBlass = akzente.flatMap((akzent) => unterGrenze(tokens(farbe, true, { "--accent": akzent, "--accent-contrast": "#111113" }), PAARE, 4.5));
      expect(zuBlass).toEqual([]);
    });
  }

  // Ohne eigenen Anteil für beide Tönungen drehte sich die Stufe in Graphit dunkel um
  for (const farbe of FARBEN)
    for (const dunkel of [false, true])
      it(`${farbe}${dunkel ? " dunkel" : ""}: --accent-surface-subtle ist blasser als --accent-surface`, () => {
        const t = tokens(farbe, dunkel);
        expect(kontrast(t["--accent-surface-subtle"]!, t["--background-color"]!)).toBeLessThan(kontrast(t["--accent-surface"]!, t["--background-color"]!));
      });

  // Folgte --link-hover dem Akzent, würde ein für die Lesbarkeit dunkler gesetzter Link beim Überfahren wieder hell
  it("ein eigener --link bleibt im hellen Modus auch beim Überfahren lesbar, ab Werk wie --accent-hover", () => {
    const orange = { "--accent": "#ff8c00", "--link": "#8a4b00" };
    for (const farbe of FARBEN) {
      expect(unterGrenze(tokens(farbe, false, orange), [["--link-hover", FLAECHEN]], 4.5), farbe).toEqual([]);
      const abWerk = tokens(farbe, false);
      expect(abWerk["--link-hover"], farbe).toBe(abWerk["--accent-hover"]);
    }
  });

  // Setzte ein Theme einen Ton als feste Farbe, folgte er dort dem eigenen --accent eines Betreibers nicht mehr
  it("Töne aus Akzent und Fundstelle sind in keinem Theme eine feste Farbe", () => {
    const themes = [...ebene.matchAll(/^(\[data-theme="\w+"\](?:\[data-mode="dark"\])?) \{([^}]*)\}/gm)];
    expect(themes).toHaveLength(2 * (FARBEN.length - 1));
    const fest = /--(accent|finding)-(?:hover|text|surface|surface-subtle): (?!color-mix\(in srgb, var\(--\1\))/;
    expect(themes.filter(([, , inhalt]) => fest.test(inhalt!)).map(([, selektor]) => selektor)).toEqual([]);
  });

  // Mit 75 % Akzent wechselte der fast weiße Hauptknopf in Graphit dunkel kaum sichtbar; 1,2 : 1 wie mit den festen Farben zuvor
  for (const farbe of FARBEN)
    for (const dunkel of [false, true])
      it(`${farbe}${dunkel ? " dunkel" : ""}: Hauptknopf beim Überfahren erkennbar anders`, () => {
        const t = tokens(farbe, dunkel);
        expect(kontrast(t["--accent-hover"]!, t["--accent"]!)).toBeGreaterThanOrEqual(1.2);
      });

  // Gebuchte Werte muss man lesen können: Schrift und Fläche aus der Regel für gesperrte Felder, ohne Deckkraft darüber
  const gesperrt = block(GESPERRTE_FELDER);
  for (const farbe of FARBEN)
    for (const dunkel of [false, true])
      it(`${farbe}${dunkel ? " dunkel" : ""}: Schrift gesperrter Felder auf ihrer Fläche mindestens 4,5 : 1`, () => {
        const t = tokens(farbe, dunkel);
        const token = (eigenschaft: string) => t[gesperrt[eigenschaft]?.match(/^var\((--[\w-]+)\)$/)?.[1] ?? ""];
        expect(gesperrt.opacity).toBe("1");
        expect(kontrast(token("color")!, token("background-color")!)).toBeGreaterThanOrEqual(4.5);
      });

  // Platzhalter in den Positionen des Belegeditors stehen in --text-subtle ohne Deckkraft, also gelten die 4,5 : 1 von --text-subtle auf
  // der Fläche der Felder; „Beschreibung ergänzen“ steht in --text-subtle auf der getönten Position (#358)
  it("Platzhalter in den Positionen in --text-subtle ohne Deckkraft", () => {
    expect(block(".positionen-karte-beleg ::placeholder")).toEqual({ color: "var(--text-subtle)", opacity: "1" });
    expect(block(".line-row input, .line-row select")["background-color"]).toBe("var(--surface)");
  });
  for (const farbe of FARBEN)
    for (const dunkel of [false, true])
      it(`${farbe}${dunkel ? " dunkel" : ""}: --text-subtle auf der Fläche einer Position mindestens 4,5 : 1`, () => {
        const t = tokens(farbe, dunkel);
        expect(kontrast(t["--text-subtle"]!, mischen(t["--text"]!, t["--surface"]!, 0.06))).toBeGreaterThanOrEqual(4.5);
      });

  // Wo man mit den Pfeilen steht, zeigt in Auswahllisten der Fokusring wie an jedem Bedienelement (:focus-visible), nach
  // innen versetzt und nicht nur die Tönung (WCAG 1.4.11); kein Balken an einer Seite. Er grenzt an die Tönung der Zeile
  // und an die Fläche der Liste
  const focusRule = block(":focus-visible");
  const ring = block(".option-list-keyboard .combobox-option.active");
  for (const theme of FARBEN)
    for (const dark of [false, true])
      it(`${theme}${dark ? " dunkel" : ""}: Fokusring des aktiven Eintrags gegen Zeile und Liste mindestens 3 : 1`, () => {
        const t = tokens(theme, dark);
        expect(ring.outline).toBe(focusRule.outline);
        expect(ring["outline-offset"]).toBe("-2px");
        expect(block(".combobox-option.active")["box-shadow"]).toBeUndefined();
        expect(kontrast(t["--focus-ring-color"]!, t["--accent-surface-subtle"]!)).toBeGreaterThanOrEqual(3);
        expect(kontrast(t["--focus-ring-color"]!, t["--surface"]!)).toBeGreaterThanOrEqual(3);
      });

  it("Überfahren zeigt in Auswahl und Combobox dieselbe Fläche wie der aktive Eintrag", () => {
    const hover = css.match(/@media \(hover: hover\) \{ \.combobox-option:hover \{ background: ([^;]+); \} \}/)?.[1];
    expect(hover).toBe(block(".combobox-option.active").background);
  });

  // Als Link nähme ein Chip sonst unter dem Zeiger die Farbe von a:hover an
  it("Filter-Chips behalten unter dem Zeiger ihre Schriftfarbe", () => {
    expect(block(".chip:hover:not(:disabled, .active)").color).toBe(block(".chip").color);
  });

  it("Filter-Chips zeigen das Überfahren nur mit Maus, auf Touchgeräten bliebe die Fläche nach dem Tippen stehen", () => {
    expect(css).toContain("@media (hover: hover) { .chip:hover:not(:disabled, .active) { background: var(--surface-hover); } }");
  });

  it("erzwungene Farben: Der aktive Eintrag einer Auswahlliste behält eine Kontur", () => {
    expect(css).toMatch(/@media \(forced-colors: active\) \{[^@]*\.combobox-option\.active \{ outline: 2px solid Highlight; outline-offset: -2px; \}/);
  });

  /**
   * Die gewählte Umsatzzeile der Bankseite (#2292): Tönung und Kontur rundum statt eines Balkens an einer Seite (DESIGN.md). Die
   * Tönung allein hat gegen die Karte nur etwa 1,1 : 1, die Kontur muss die 3 : 1 tragen (WCAG 1.4.11).
   */
  const WAEHLT_ZEILE = ".tx-row.selected";
  const WAEHLT_ZEILE_MIT_MARKIERFELD = ".card:has(.tx-check) .tx-wrap:has(> .tx-row.selected)";

  it("kein farbiger Balken an einer Seite: kein innerer Schatten nur mit waagrechtem Versatz", () => {
    const versatz = String.raw`-?(?:[1-9]\d*(?:\.\d+)?|0?\.\d*[1-9]\d*)(?:px|rem|em)?\s+0(?:px)?\s+0(?:px)?`;
    // `inset` steht in CSS vor oder nach den Maßen
    const balken = new RegExp(String.raw`box-shadow:[^;}]*(?:inset\s+${versatz}(?![\d.])|${versatz}(?![\d.])[^;},]*\binset\b)`);
    expect("box-shadow: inset 3px 0 0 var(--accent)").toMatch(balken);
    expect("box-shadow: inset -2px 0 0 red").toMatch(balken);
    expect("box-shadow: inset 0 0 0 1px red").not.toMatch(balken);
    expect("box-shadow: 3px 0 0 var(--accent) inset").toMatch(balken);
    expect("box-shadow: inset 0 -1px 0 red").not.toMatch(balken);
    expect(css).not.toMatch(balken);
  });

  for (const theme of FARBEN)
    for (const dark of [false, true])
      it(`${theme}${dark ? " dunkel" : ""}: Kontur der gewählten Umsatzzeile in --accent, gegen Tönung und Karte mindestens 3 : 1`, () => {
        const t = tokens(theme, dark);
        for (const selektor of [WAEHLT_ZEILE, WAEHLT_ZEILE_MIT_MARKIERFELD]) {
          const regel = block(selektor);
          expect(regel.outline, selektor).toBe("1px solid var(--accent)");
          expect(regel["outline-offset"], selektor).toBe("-1px");
          expect(regel.background, selektor).toBe("var(--surface-selected, var(--accent-surface-subtle))");
          expect(regel["box-shadow"], selektor).toBeUndefined();
        }
        expect(kontrast(t["--accent"]!, t["--accent-surface-subtle"]!)).toBeGreaterThanOrEqual(3);
        expect(kontrast(t["--accent"]!, t["--surface"]!)).toBeGreaterThanOrEqual(3);
      });

  it("mit Markierfeld trägt nur der Umschlag die Kontur, die Zeile nur bei Tastaturfokus ihren Fokusring", () => {
    expect(css).toMatch(/\n\.card:has\(\.tx-check\) \.tx-wrap > \.tx-row\.selected:not\(:focus-visible\) \{ outline: none; \}/);
  });

  it("erzwungene Farben: Die gewählte Umsatzzeile behält ihre Kontur, mit Markierfeld auf dem Umschlag", () => {
    expect(css).toMatch(
      /@media \(forced-colors: active\) \{[^@]*\.tx-row\.selected, \.card:has\(\.tx-check\) \.tx-wrap:has\(> \.tx-row\.selected\) \{ outline: 2px solid Highlight; outline-offset: -2px; \}/,
    );
  });

  it("rechnet wie WCAG: Schwarz auf Weiß 21 : 1, #777 auf Weiß 4,48 : 1", () => {
    expect(kontrast("#000", "#fff")).toBeCloseTo(21, 5);
    expect(kontrast("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
  });

  it("liest die Kaskade aus styles.css: Ozean dunkel mit eigenem Akzent, Links hell und dunkel", () => {
    expect(tokens("ozean", true)["--accent"]).toBe("#6aa8f0");
    // --link → --accent-text → 75 % von --accent mit Weiß
    expect(tokens("ozean", true)["--link"]).toBe("#8fbef4");
    expect(tokens("ozean", true)["--background-color"]).toBe("#111113");
    expect(tokens("wald", false)["--link"]).toBe("#1f6f5c");
  });
});

/**
 * Nicht-Text-Kontrast (WCAG 2.2, 1.4.11): Was ein Bedienelement erkennbar macht, braucht 3 : 1 gegen die Farbe daneben.
 * Felder, Auswahllisten, Chips und Suchfelder erkennt man nur an ihrem Rahmen; Knöpfe mit Text an Text und Fläche, ihr
 * Rahmen bleibt `--border-color-strong`. Gesperrte Felder sind nach 1.4.11 ausgenommen und bleiben blasser (`--border-color`).
 */
describe("Nicht-Text-Kontrast der Themes (WCAG 1.4.11)", () => {
  /** Vordergrund → Flächen daneben; jedes Paar braucht 3 : 1 */
  const BEDIENELEMENTE: [string, string[]][] = [
    // Felder stehen auf Karten und, etwa in der Filterleiste, direkt auf dem Grund
    ["--control-border-color", FLAECHEN],
    // Fokusring (--focus-ring-color, ab Werk --accent): am Feld auf dem eigenen Rahmen, am Knopf daneben; dazu der aktive Reiter
    ["--focus-ring-color", FLAECHEN],
    // Akzent als Rahmen gewählter Einträge, etwa im Segment und an den Kacheln der Vorlagen
    ["--accent", FLAECHEN],
    // Felder der Navigation (Farbe und Modus, Firmensuche) und ihr Fokusring; der Fokusring auch um den gewählten Punkt
    ["--nav-control-border-color", ["--nav-background-color"]],
    ["--nav-accent", ["--nav-background-color", "--nav-surface"]],
    // Ausgelesene Werte „laut Beleg“ (#1975): gestrichelter Rahmen auf der Karte und auf der eigenen Tönung
    ["--extracted-border-color", ["--surface", "--extracted-surface"]],
    // Rahmen eines Felds mit Fehler (#2917), auch ausgelesen auf dessen Tönung; die Meldung am Feld sagt den Fehler,
    // die Farbe ergänzt sie (WCAG 1.4.1)
    ["--danger", [...FLAECHEN, "--extracted-surface"]],
  ];
  for (const farbe of FARBEN)
    for (const dunkel of [false, true])
      it(`${farbe}${dunkel ? " dunkel" : ""}: Rahmen der Felder und Fokusringe mindestens 3 : 1`, () => {
        expect(unterGrenze(tokens(farbe, dunkel), BEDIENELEMENTE, 3)).toEqual([]);
      });

  // Das Design der Leiste der Navigation gilt überall (styles.css am Anfang, DESIGN.md › Navigation): Der Daumen in
  // --text mit 55 % Deckkraft auf durchsichtiger Bahn, gegen Grund und Fläche mindestens 3 : 1. Am Fensterrand
  // behält die Leiste ihre klassische Breite, nur die inneren Bereiche sind schmal; auf --nav-background-color färbt die
  // Navigation den Daumen mit --nav-text um (e2e/navigation-rollen.spec.ts)
  for (const farbe of FARBEN)
    for (const dunkel of [false, true])
      it(`${farbe}${dunkel ? " dunkel" : ""}: Daumen der Leiste auf Grund und Fläche mindestens 3 : 1`, () => {
        const t = tokens(farbe, dunkel);
        expect(css).toMatch(/:root \{ scrollbar-color: color-mix\(in srgb, var\(--text\) 55%, transparent\) transparent; \}/);
        // Die klassische Breite am Fensterrand, schmal überall sonst
        expect(css).toMatch(/\* \{ scrollbar-width: thin; \}\nhtml \{ scrollbar-width: auto; \}/);
        for (const flaeche of FLAECHEN)
          expect(kontrast(mischen(t["--text"]!, t[flaeche]!, 0.55), t[flaeche]!), `--text mit 55 % auf ${flaeche}`).toBeGreaterThanOrEqual(3);
      });

  // „davon privat nach Fläche“ im Belegeditor und die Fläche im Dauerbeleg sind getönt (#2343, DESIGN.md › Positionen im
  // Editor). Dort mischt der Editor --text in den Rahmen der Felder, damit er 3 : 1 hält.
  const FLAECHE_POSITION = 0.06;
  const RAHMEN_AUF_FLAECHE = 0.25;
  for (const farbe of FARBEN)
    for (const dunkel of [false, true])
      it(`${farbe}${dunkel ? " dunkel" : ""}: Rahmen der Felder auf der Fläche einer Position mindestens 3 : 1`, () => {
        const t = tokens(farbe, dunkel);
        const flaeche = mischen(t["--text"]!, t["--surface"]!, FLAECHE_POSITION);
        // Ein Feld mit Fehler behält dort sein --danger, ungemischt
        const toene = { Rahmen: mischen(t["--text"]!, t["--control-border-color"]!, RAHMEN_AUF_FLAECHE), "Rahmen mit Fehler": t["--danger"]! };
        const zuWenig = Object.entries(toene)
          .map(([name, ton]) => ({ name, wert: Math.round(kontrast(ton, flaeche) * 1000) / 1000 }))
          .filter(({ wert }) => wert < 3);
        expect(zuWenig).toEqual([]);
      });
  // Rollbare Listen (Combobox, Blatt am Handy) und die Navigation zeigen eine schmale Leiste, deren Daumen in der
  // Schriftfarbe mit 55 % Deckkraft über der Fläche darunter liegt (DESIGN.md › Felder bzw. › Navigation)
  for (const farbe of FARBEN)
    for (const dunkel of [false, true])
      it(`${farbe}${dunkel ? " dunkel" : ""}: Daumen der schmalen Rollleisten mindestens 3 : 1`, () => {
        const t = tokens(farbe, dunkel);
        expect(kontrast(mischen(t["--text"]!, t["--surface"]!, 0.55), t["--surface"]!), "Combobox-Liste auf --surface").toBeGreaterThanOrEqual(3);
        expect(
          kontrast(mischen(t["--nav-text"]!, t["--nav-background-color"]!, 0.55), t["--nav-background-color"]!),
          "Navigation auf --nav-background-color",
        ).toBeGreaterThanOrEqual(3);
      });
  it("die Regeln der Rollleisten nehmen die Schriftfarbe mit 55 % Deckkraft", () => {
    expect(block('.combobox-popup [role="listbox"]')["scrollbar-color"]).toBe("color-mix(in srgb, var(--text) 55%, transparent) transparent");
    expect(block(".nav-body, .firma-liste, .firma-dropdown-menue")["scrollbar-color"]).toBe("color-mix(in srgb, var(--nav-text) 55%, transparent) transparent");
  });

  it("die Regeln der getönten Flächen mischen mit denselben Anteilen wie der Test", () => {
    expect(block(":root")["--control-border-color-strong"]).toBe(`color-mix(in srgb, var(--text) ${RAHMEN_AUF_FLAECHE * 100}%, var(--control-border-color))`);
    // „davon privat nach Fläche“ im Belegeditor (#2721) und die Fläche im Dauerbeleg: eine Regel für beide (#355)
    const regel = ":is(.position-flaeche, .dauerbeleg-flaeche-rahmen) > .flaeche-block";
    const flaeche = block(regel);
    expect(flaeche.background, regel).toBe(`color-mix(in srgb, var(--text) ${FLAECHE_POSITION * 100}%, var(--surface))`);
    expect(flaeche["--control-border-color"], regel).toBe("var(--control-border-color-strong)");
    // Die Entnahme nur zum Lesen mit dem blassen Rahmen eines gesperrten Felds, nicht wie ein Feld zum Eintippen; ebenso ein
    // Wert, den das Formular festlegt (Satz 0 % im Dauerbeleg ohne Steuerausweis)
    expect(block(".flaeche-entnahme input[readonly]")["border-color"]).toBe("var(--border-color)");
    expect(block(".feld-lesen > input[readonly]")["border-color"]).toBe("var(--border-color)");
  });

  // Die Regeln der Felder nehmen den Token wirklich, nicht --border-color-strong oder --border-color
  const RAHMEN: [string, string, string][] = [
    [".field input", "border", "--control-border-color"],
    ["select", "border", "--control-border-color"],
    ["textarea", "border", "--control-border-color"],
    [".combobox input", "border", "--control-border-color"],
    [".select-button", "border", "--control-border-color"],
    [".month-picker-trigger", "border", "--control-border-color"],
    [".kz-row input", "border", "--control-border-color"],
    [".zeilen-feld", "border", "--control-border-color"],
    [".line-row input, .line-row select", "border", "--control-border-color"],
    [".line-row .line-detail", "border", "--control-border-color"],
    [".chip", "border", "--control-border-color"],
    [".search-box", "border", "--control-border-color"],
    [".nav-theme-button", "border", "--nav-control-border-color"],
  ];
  it.each(RAHMEN)("%s: Rahmen (%s) aus %s", (selektor, eigenschaft, token) => {
    expect(block(selektor)[eigenschaft]).toMatch(new RegExp(`var\\(${token}\\)$`));
  });

  it("Eingaben in Tabellen der Auswertungen (auswertungen.css) haben den Rahmen aus --control-border-color", () => {
    const auswertungen = readFileSync(new URL("../styles/auswertungen.css", import.meta.url), "utf8");
    expect(auswertungen).toMatch(/\.report-table td select \{[^}]*border: 1px solid var\(--control-border-color\);/);
  });

  it("Suche in „Firma wechseln“ (firma-wechseln.css) hat den Rahmen aus --nav-control-border-color", () => {
    const firma = readFileSync(new URL("../styles/firma-wechseln.css", import.meta.url), "utf8");
    expect(firma).toMatch(/\n\.firma-suche input \{[^}]*border-color: var\(--nav-control-border-color\);/);
  });

  it("gesperrte Felder bleiben blasser (1.4.11 nimmt sie aus)", () => {
    expect(block(GESPERRTE_FELDER)["border-color"]).toBe("var(--border-color)");
  });

  const gesperrteAuswahl = 'input:is([type="checkbox"], [type="radio"]):disabled';
  it("im Druck und bei erzwungenen Farben zeichnet der Browser die gesperrte Auswahl", () => {
    expect(css).toContain(`@media screen and (forced-colors: none) {\n${gesperrteAuswahl} {`);
  });

  // Auch eine gesperrte Auswahl muss ablesbar sein, etwa nach der Buchung der AfA (#3172).
  it("gesperrte Kästchen und Optionsfelder haben den blassen Rahmen und die Fläche gesperrter Felder", () => {
    expect(block(gesperrteAuswahl)).toMatchObject({
      appearance: "none",
      border: "1px solid var(--border-color)",
      "background-color": "var(--background-color)",
      opacity: "1",
    });
  });

  it("Haken, Strich und Punkt gesperrter Felder haben eine sichtbare Fläche", () => {
    // Ohne Grid bleibt das leere ::before inline und damit trotz Breite und Höhe unsichtbar.
    expect(block(gesperrteAuswahl).display).toBe("inline-grid");
    for (const auswahl of ['[type="checkbox"]:disabled:checked', '[type="checkbox"]:disabled:indeterminate', '[type="radio"]:disabled:checked']) {
      const zeichen = block(`input${auswahl}::before`);
      expect(zeichen).toMatchObject({ content: '""', "background-color": "var(--text-subtle)" });
      expect(zeichen.width).toMatch(/^[1-9]\d*px$/);
      expect(zeichen.height).toMatch(/^[1-9]\d*px$/);
    }
  });
  for (const farbe of FARBEN)
    for (const dunkel of [false, true])
      it(`${farbe}${dunkel ? " dunkel" : ""}: Haken, Strich und Punkt gesperrter Felder mindestens 3 : 1`, () => {
        const t = tokens(farbe, dunkel);
        expect(kontrast(t["--text-subtle"]!, t["--background-color"]!)).toBeGreaterThanOrEqual(3);
      });

  // Eine Regel für alle Felder statt einer je Bauteil (#2917). In der Kaskade danach der Fokus, damit der Ring in --focus-ring-color
  // bleibt, und die gesperrten Felder, die auch mit Fehler blass bleiben; die Kaskade im Browser prüft felder-fehler.spec.ts
  it("Felder mit Fehler tragen den Rahmen aus --danger, vor Fokus und Sperre", () => {
    expect(block(FELDER_MIT_FEHLER)["border-color"]).toBe("var(--danger)");
    expect(block(FELDER_MIT_FOKUS)).toEqual({
      outline: "2px solid var(--focus-ring-color)",
      "outline-offset": "-1px",
      "border-color": "var(--focus-ring-color)",
    });
    const stelle = (selektor: string) => css.indexOf(`\n${selektor} {`);
    expect(stelle(FELDER_MIT_FEHLER)).toBeLessThan(stelle(FELDER_MIT_FOKUS));
    expect(stelle(FELDER_MIT_FOKUS)).toBeLessThan(stelle(GESPERRTE_FELDER));
    // Keine zweite Regel je Bauteil neben der gemeinsamen
    const eigene = css.match(/\n[^\n{]*\[aria-invalid="true"\][^\n{]*\{ border-color: var\(--danger\); \}/g) ?? [];
    expect(eigene.map((regel) => regel.trim())).toEqual([`${FELDER_MIT_FEHLER} { border-color: var(--danger); }`]);
  });

  // Ein neues Feld kommt in alle drei Regeln (DESIGN.md › Felder), sonst fehlt ihm Rot, Ring oder Sperre
  it("Fehler, Fokus und Sperre nennen dieselben Felder", () => {
    const felder = (liste: string, zustand: string) => liste.split(", ").map((selektor) => selektor.replace(zustand, ""));
    expect(felder(GESPERRTE_FELDER, ":disabled")).toEqual(felder(FELDER_MIT_FEHLER, '[aria-invalid="true"]'));
    expect(felder(FELDER_MIT_FOKUS, ":focus-visible")).toEqual([...felder(FELDER_MIT_FEHLER, '[aria-invalid="true"]'), '.select-button[aria-expanded="true"]']);
  });

  it("ausgelesene Werte mit Fehler: durchgezogener Rahmen in --danger statt gestrichelt, gesperrt nicht", () => {
    expect(block('.summen-tabelle .summen-feld.ausgelesen[aria-invalid="true"]:enabled')).toEqual({
      "border-style": "solid",
      "border-color": "var(--danger)",
    });
  });
});

describe("Fundstellen auf dem Beleg (--finding*)", () => {
  // Sie stehen auf weißem Papier und behalten deshalb auch im dunklen Modus die Akzentwerte des hellen (DESIGN.md › Farben und Themes)
  for (const theme of FARBEN)
    for (const dark of [false, true])
      it(`${theme}${dark ? " dunkel" : ""}: Akzentwerte des hellen Modus, Nummern mindestens 4,5 : 1`, () => {
        const t = tokens(theme, dark);
        const light = tokens(theme, false);
        expect([t["--finding"], t["--finding-text"], t["--finding-surface"]]).toEqual([light["--accent"], light["--accent-text"], light["--accent-surface"]]);
        expect(kontrast(t["--finding-text"]!, t["--finding-surface"]!), "--finding-text auf --finding-surface").toBeGreaterThanOrEqual(4.5);
        expect(kontrast("#fff", t["--finding"]!), "Weiß auf --finding (aktive Nummer)").toBeGreaterThanOrEqual(4.5);
      });
});

describe("Farbmuster der Farbschema-Auswahl", () => {
  // Das Muster (ThemePicker.tsx) zeigt jede Farbe außerhalb ihres Themes, also stehen die Werte eigens in styles.css
  for (const theme of FARBEN) {
    it(`${theme}: Muster aus dem Akzent hell und dunkel`, () => {
      const swatch = block(`.theme-swatch[data-swatch="${theme}"]`);
      expect(swatch["--swatch-light"]).toBe(tokens(theme, false)["--accent"]);
      expect(swatch["--swatch-dark"]).toBe(tokens(theme, true)["--accent"]);
    });
  }
});

describe("Liste im Ton der Navigation (.nav-tone, Darstellung)", () => {
  // WCAG 1.4.11: Haken und Fokusring der aktiven Zeile (beide --nav-accent) sind Markierungen eines Zustands, mindestens 3 : 1
  for (const theme of FARBEN) {
    for (const dark of [false, true]) {
      it(`${theme}${dark ? " dunkel" : ""}: Haken und Fokusring heben sich mit 3 : 1 ab`, () => {
        const t = tokens(theme, dark);
        for (const surface of ["--nav-background-color", "--nav-surface"]) {
          expect(kontrast(t["--nav-accent"]!, t[surface]!), `--nav-accent auf ${surface}`).toBeGreaterThanOrEqual(3);
        }
      });
    }
  }
});
