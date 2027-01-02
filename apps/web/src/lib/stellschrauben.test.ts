import { readdirSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { UmsatzBetrag } from "../components/BankGebuehr.tsx";
import { THEMES } from "./theme.ts";

/**
 * Stellschrauben für Betreiber (#3241, #3395): Hintergrund, Schatten und Rand der Karten, Glas schwebender Flächen, Fokus
 * und Strich unter Links, Maße der Navigation, Auswahl und „In Ordnung“ (#4540). Jede ist optional, ihre Vorgabe ist der
 * Wert von vorher, sodass sich ohne `betreiber.css` nichts ändert (docs/installation-marke.md › Farben und Rundungen). Ob
 * die Werte im Browser greifen, prüft e2e/design-variablen.spec.ts.
 */

const ohneKommentare = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]+/gm, "");
const css = ohneKommentare(readFileSync(new URL("../styles.css", import.meta.url), "utf8"));
const ebene = ohneKommentare(
  [...readFileSync(new URL("../styles.css", import.meta.url), "utf8").matchAll(/^@layer tokens \{(\n[\s\S]*?\n)\}/gm)].map((m) => m[1]).join(""),
);

/** Die Deklarationen des ersten Blocks mit genau diesem Selektor am Zeilenanfang */
function block(selektor: string, quelle = css): Record<string, string> {
  const start = quelle.indexOf(`\n${selektor} {`);
  if (start < 0) throw new Error(`${selektor} fehlt`);
  const offen = quelle.indexOf("{", start) + 1;
  const text = quelle.slice(offen, quelle.indexOf("}", offen));
  return Object.fromEntries([...text.matchAll(/([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

/** Alle Stylesheets der App, ohne Kommentare: styles.css und die Ordner, in denen CSS liegt (nicht rekursiv über src) */
function stylesheets(): [string, string][] {
  const ordner = new URL("../", import.meta.url);
  const dateien = [
    "styles.css",
    ...["styles", "components"].flatMap((unter) =>
      readdirSync(new URL(`${unter}/`, ordner))
        .filter((datei) => datei.endsWith(".css"))
        .map((datei) => `${unter}/${datei}`),
    ),
  ];
  return dateien.map((datei) => [datei, ohneKommentare(readFileSync(new URL(datei, ordner), "utf8"))]);
}

/** Innerste Regeln eines Stylesheets als Selektor und Deklarationen, auch in @media */
const regeln = (text: string) => [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selektor: m[1]!.trim(), deklarationen: m[2]! }));

describe("Stellschrauben für Betreiber", () => {
  it("haben in @layer tokens die Vorgaben von vorher", () => {
    const vorgaben = block(":root", ebene);
    expect(vorgaben["--background-image"]).toBe("none");
    expect(vorgaben["--card-shadow"]).toBe("var(--shadow-xs)");
    expect(vorgaben["--overlay-backdrop-filter"]).toBe("none");
    expect(vorgaben["--focus-ring-color"]).toBe("var(--accent)");
    expect(vorgaben["--tab-indicator-color"]).toBe("var(--accent)");
    // Links im Inhalt unterstreicht schon der Browser, in der Farbe der Schrift; der Rand der Karten ist die Linie von vorher
    expect(vorgaben["--link-decoration-line"]).toBe("underline");
    expect(vorgaben["--link-decoration-color"]).toBe("currentColor");
    expect(vorgaben["--card-border-color"]).toBe("var(--border-color)");
    expect(vorgaben["--nav-wordmark-height"]).toBe("28px");
    expect(vorgaben["--nav-width"]).toBe("232px");
    expect(vorgaben["--chip-radius"]).toBe("18px");
    // Ohne Wert: Je Stelle gilt der Rückfall aus var(), siehe unten
    for (const name of ["--surface-selected", "--overlay-shadow", "--success"]) expect(vorgaben[name], name).toBe("initial");
    // Nur unter :root, damit --focus-ring-color, --card-shadow und --card-border-color jedem Modus und jedem Theme folgen
    for (const selektor of THEMES.flatMap(({ id }) => [`[data-theme="${id}"]`, `[data-theme="${id}"][data-mode="dark"]`]).concat('[data-mode="dark"]'))
      for (const name of [
        "--background-image",
        "--card-shadow",
        "--overlay-backdrop-filter",
        "--focus-ring-color",
        "--tab-indicator-color",
        "--link-decoration-line",
        "--link-decoration-color",
        "--card-border-color",
        "--nav-wordmark-height",
        "--nav-width",
        "--chip-radius",
        "--surface-selected",
        "--overlay-shadow",
        "--success",
      ])
        expect(ebene.includes(`\n${selektor} {`) ? block(selektor, ebene)[name] : undefined, `${name} in ${selektor}`).toBeUndefined();
  });

  // Als Ebenen der Kurzschrift, damit ein Betreiber Lage, Größe und `fixed` je Ebene mitgeben kann; die Farbe bleibt --background-color
  it("legen ein Bild über die Farbe des Grunds", () => {
    expect(block("body").background).toBe("var(--background-image) var(--background-color)");
  });

  // Klebende Leisten verdecken den Grund beim Rollen; in reiner Farbe stünden sie als Streifen über dem Bild. Mit `fixed`
  // liegt das Bild in ihnen genau wie im body
  it("zeigen das Bild auch in den klebenden Leisten", () => {
    const hintergrund = (text: string, selektor: string) =>
      regeln(text)
        .filter((regel) => regel.selektor === selektor)
        .flatMap((regel) => [...regel.deklarationen.matchAll(/(?:^|[;\s])background:\s*([^;]+);/g)].map((m) => m[1]!.trim()));
    const leisten = [...hintergrund(css, ".page-head"), ...hintergrund(css, ".action-bar")];
    expect(leisten).toEqual(Array(2).fill("var(--background-image) var(--background-color)"));
  });

  // Glas nur über der Seite: Eine Karte mit backdrop-filter wäre ein eigener Stapelkontext, die nächste Karte verdeckte
  // dann Menüs, die über ihren Rand ragen (Monatsauswahl, Split-Menü, Erklärung)
  it("geben Karten den Schatten, schwebenden Flächen das Glas", () => {
    expect(block(".card")["box-shadow"]).toBe("var(--card-shadow)");
    // Eine angesprungene Karte endet im Schatten der Karten: Die
    // Animation läuft mit forwards, ihr letzter Schritt bliebe sonst stehen. Den kleinen Schatten direkt trägt nur .btn
    const klein = stylesheets().flatMap(([datei, text]) =>
      regeln(text)
        .filter((regel) => /box-shadow:\s*var\(--shadow-xs\)/.test(regel.deklarationen))
        .map((regel) => `${datei}: ${regel.selektor}`),
    );
    expect(klein).toEqual(["styles.css: .btn"]);
    expect(css).toMatch(/@keyframes hervorheben \{[^@]*100% \{[^}]*box-shadow: var\(--card-shadow\)/);
    const glas = regeln(css).filter((regel) => /(?<![\w-])backdrop-filter:/.test(regel.deklarationen));
    expect(glas.map((regel) => regel.deklarationen.trim())).toEqual(["backdrop-filter: var(--overlay-backdrop-filter);"]);
    // Das Positionsblatt hält Menüs mit position: fixed (MoreActionsMenu schwebend über LineHeader). Mit backdrop-filter
    // würde es deren Containing Block: Das Menü rutschte um die Lage des Blatts und würde abgeschnitten
    expect(glas[0]!.selektor).toBe(
      ":is(.combobox-popup, .split-menu, .month-picker-popup, .erklaerung-text, .format-bar, .hilfe-tipp-blase, .chart-tooltip, .option-sheet, .design-sheet, .confirm-dialog, .form-dialog, .muster-dialog, .cmd-dialog)",
    );
  });

  // Der Rückfall ist der Wert von vorher; ohne ihn stünde die Stelle ab Werk ganz ohne Schatten da (#4540)
  it("nehmen auf schwebenden Flächen --overlay-shadow und sonst ihren eigenen Schatten", () => {
    const mitSchatten = stylesheets().flatMap(([, text]) => regeln(text).filter((regel) => regel.deklarationen.includes("var(--overlay-shadow")));
    expect(mitSchatten.filter((regel) => !/box-shadow: var\(--overlay-shadow, 0 \d+px \d+px rgba?\([^)]+\)\);/.test(regel.deklarationen))).toEqual([]);
    const selektoren = mitSchatten.map((regel) => regel.selektor).join("\n");
    // Was Glas trägt, trägt auch den Schatten, außer Blättern (er fällt nach oben) und Dialogen (sie haben keinen)
    const glas = regeln(css).find((regel) => regel.deklarationen.includes("backdrop-filter: var(--overlay-backdrop-filter)"))!;
    const schwebend = [...glas.selektor.matchAll(/\.[\w-]+/g)].map((m) => m[0]).filter((klasse) => !/-(?:sheet|dialog)$/.test(klasse));
    expect(schwebend.filter((klasse) => !selektoren.includes(klasse))).toEqual([]);
    for (const klasse of [
      ".nav-flyout",
      ".nav-tip",
      ".theme-picker-list",
      ".firma-dropdown-menue",
      ".status-tip",
      ".btn-tip",
      ".brand-firma-voll",
      ".sortable-block.dragging",
    ])
      expect(selektoren, klasse).toContain(klasse);
  });

  it("tönen Gewähltes mit --surface-selected, sonst wie vorher mit dem Akzent", () => {
    const gewaehlt = stylesheets().flatMap(([datei, text]) =>
      regeln(text)
        .filter((regel) => regel.deklarationen.includes("var(--surface-selected"))
        .map(
          (regel) =>
            `${datei}: ${regel.selektor.replace(/\s+/g, " ")} ${regel.deklarationen.match(/var\(--surface-selected, var\((--accent-surface(?:-subtle)?)\)\)/)?.[1]}`,
        ),
    );
    expect(gewaehlt.sort()).toEqual(
      [
        "styles.css: .korrektur-auswahl .checkbox:has(:checked) --accent-surface",
        'styles.css: .settings-nav-link:is([aria-current="page"], [data-standard]) --accent-surface',
        "styles.css: .card:has(.tx-check) .tx-wrap:has(> .tx-row.selected) --accent-surface-subtle",
        "styles.css: .tx-row.selected --accent-surface-subtle",
        'styles.css: .segmented .btn[aria-current="page"], .segmented .btn[aria-pressed="true"] --accent-surface',
        'styles.css: .layout-kachel[aria-current="true"] --accent-surface',
        "styles/auswertungen.css: .report-table tr[aria-current] > td --accent-surface",
        "styles/auswertungen.css: .stack-table tr[aria-current] --accent-surface",
        'styles/auswertungen.css: .kunden-tabelle td:has(> [aria-expanded="true"]) --accent-surface-subtle',
        'styles/bank.css: .konto-kachel[aria-current="page"], .konto-kachel[aria-current="page"]:hover --accent-surface',
        "styles/kontakte.css: .table-row.selected --accent-surface-subtle",
        "styles/kontakte.css: .year-bars .year.selected .hit --accent-surface-subtle",
        "styles/plan.css: .plan-tabelle tr[aria-current] > * --accent-surface",
      ].sort(),
    );
  });

  it("zeigen „In Ordnung“ in --success, sonst wie vorher im Akzent", () => {
    expect(block(".status-ok")).toEqual({
      "--status-dot": "var(--success, var(--accent))",
      "--status-ink": "var(--success-text)",
      "--status-soft": "var(--success-surface)",
    });
    expect(block(".banner-ok")).toEqual({
      background: "var(--success-surface)",
      color: "var(--success-text)",
    });
    const archiv = ohneKommentare(readFileSync(new URL("../styles/archiv.css", import.meta.url), "utf8"));
    expect(block(".checks .ok", archiv).color).toBe("var(--success, var(--link))");
    expect(block(".vorpruefung-erledigt svg").color).toBe("var(--success-text)");
    // Ohne --success ist auch die Mischung ungültig, erst dann greift der Rückfall: Beide Modi müssen sie aus --success mischen
    expect(block(":root", ebene)).toMatchObject({
      "--success-text": "var(--from-success-text, var(--accent-text))",
      "--success-surface": "var(--from-success-surface, var(--accent-surface))",
    });
    for (const selektor of [":root", '[data-mode="dark"]'])
      for (const name of ["--from-success-text", "--from-success-surface"])
        expect(block(selektor, ebene)[name], `${name} in ${selektor}`).toMatch(/^color-mix\(in srgb, var\(--success\) /);
  });

  it("zeigen Geldeingänge in --success-text, Ausgänge und Vorgemerktes nicht", () => {
    const betrag = (cent: number, vorgemerkt = false) => renderToStaticMarkup(createElement(UmsatzBetrag, { betrag: cent, gebuehr: null, vorgemerkt }));
    expect(betrag(12_345)).toContain("color:var(--success-text)");
    expect(betrag(-12_345)).not.toContain("color:");
    expect(betrag(12_345, true)).not.toContain("color:");
    const lies = (pfad: string) => readFileSync(new URL(pfad, import.meta.url), "utf8");
    expect(block(".tx-detail-kopf > .zugang", ohneKommentare(lies("../styles/bank.css"))).color).toBe("var(--success-text)");
    expect(lies("../routes/_app/-kasse-liste.tsx")).toContain('e.amount < 0 ? "var(--text)" : "var(--success-text)"');
  });

  // WebKit zeichnet die Auswahl nicht mehr selbst, sobald eine Regel für ::selection greift, auch mit revert oder einem
  // leeren var(): Die Auswahl wäre ab Werk unsichtbar. Eine eigene Farbe setzt ein Betreiber mit ::selection in betreiber.css
  it("lassen die Textauswahl dem Browser", () => {
    expect(
      stylesheets()
        .filter(([, text]) => text.includes("::selection"))
        .map(([datei]) => datei),
    ).toEqual([]);
  });

  it("zeigen den Fokusring in --focus-ring-color, den aktiven Reiter in --tab-indicator-color", () => {
    expect(block(":focus-visible").outline).toBe("2px solid var(--focus-ring-color)");
    expect(block(".tab.active")["border-bottom-color"]).toBe("var(--tab-indicator-color)");
    // Die Schritte des Umzugs sind eine Leiste wie .tab, ihr aktueller Schritt trägt dieselbe Farbe
    const archiv = ohneKommentare(readFileSync(new URL("../styles/archiv.css", import.meta.url), "utf8"));
    expect(block('.umzug-schritt[aria-current="step"]', archiv)["border-bottom-color"]).toBe("var(--tab-indicator-color)");
    expect(block(".option-list-keyboard .combobox-option.active").outline).toBe("2px solid var(--focus-ring-color)");
    const mitAkzent = stylesheets().flatMap(([datei, text]) =>
      regeln(text)
        .filter((regel) => /:focus/.test(regel.selektor) && regel.deklarationen.includes("var(--accent)"))
        .map((regel) => `${datei}: ${regel.selektor}`),
    );
    expect(mitAkzent).toEqual([]);
    expect(css).toMatch(/--pdf-viewer-focus: var\(--focus-ring-color\);/);
  });

  // Mit Spezifität 0, damit jede Klasse mit eigenem text-decoration gewinnt (Navigation, Knöpfe, Zeilen, Kacheln). Nur
  // :any-link: Ein Anker ohne href unterstreicht der Browser nicht, und so bleibt es ab Werk
  it("unterstreichen Links im Inhalt mit Spezifität 0", () => {
    expect(block(":where(a:any-link)")).toEqual({
      "text-decoration-line": "var(--link-decoration-line)",
      "text-decoration-color": "var(--link-decoration-color)",
    });
    expect(block("a").color).toBe("var(--link)");
    // Knöpfe im Linkstil stehen neben Links (etwa im Banner) und tragen denselben Strich
    const knopf = block(".link-button");
    expect(knopf["text-decoration-line"]).toBe("var(--link-decoration-line)");
    expect(knopf["text-decoration-color"]).toBe("var(--link-decoration-color)");
    expect(knopf["text-decoration"]).toBeUndefined();
    const mitStrich = stylesheets().flatMap(([datei, text]) =>
      regeln(text)
        .filter((regel) => regel.deklarationen.includes("var(--link-decoration-line"))
        .map((regel) => `${datei}: ${regel.selektor}`),
    );
    expect(mitStrich).toEqual(["styles.css: :where(a:any-link)", "styles.css: .link-button"]);
    // In Hinweis-Bannern haben Links dieselbe Farbe wie der Text (color: inherit); ohne Strich oder mit fremder
    // Strichfarbe gingen Handlungslinks im Text unter (WCAG 1.4.1)
    const bannerLink = block(".banner a:not(.btn), .banner .link-button");
    expect(bannerLink["text-decoration-line"]).toBe("underline");
    expect(bannerLink["text-decoration-color"]).toBe("currentColor");
  });

  // Nur Karten und Kontokarten; Trenner, Tabellenlinien, Dialoge und Gruppen behalten --border-color
  it("geben Karten und Kontokacheln den Rand aus --card-border-color", () => {
    const bank = ohneKommentare(readFileSync(new URL("../styles/bank.css", import.meta.url), "utf8"));
    expect(block(".card").border).toBe("1px solid var(--card-border-color)");
    expect(block(".konto-kachel", bank).border).toBe("1px solid var(--card-border-color)");
    const mitRand = stylesheets().flatMap(([datei, text]) =>
      regeln(text)
        .filter((regel) => regel.deklarationen.includes("var(--card-border-color)"))
        .map((regel) => `${datei}: ${regel.selektor}`),
    );
    expect(mitRand).toEqual(["styles.css: .card", "styles/bank.css: .konto-kachel"]);
    // Eine angesprungene Karte blendet in ihren eigenen Rand aus; eine feste Farbe im letzten Schritt bliebe mit forwards
    // stehen und wiche vom Rand des Betreibers ab
    const ende = css.match(/@keyframes hervorheben \{[^@]*?100% \{([^}]*)\}/)?.[1];
    expect(ende).toBeDefined();
    expect(ende).not.toMatch(/border-color/);
  });
});
