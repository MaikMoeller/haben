import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NACHFOLGER, veralteteVariablen } from "./betreiber-css-namen.ts";

describe("Alte Variablen in betreiber.css (#4540)", () => {
  it("nennt jeden alten Namen einmal mit dem neuen, gesetzt oder gelesen", () => {
    expect(veralteteVariablen(":root { --ground: #fff; --accent: red }\n.x { color: var( --muted ); background: var(--ground, white) }")).toEqual([
      "betreiber.css: --ground wirkt nicht mehr und heißt jetzt --background-color.",
      "betreiber.css: --muted wirkt nicht mehr und heißt jetzt --text-subtle.",
    ]);
  });

  // Die Tabelle aus #4540, unabhängig von NACHFOLGER: Ein fehlender oder vertauschter Eintrag fiele sonst nicht auf
  it.each([
    ["--ground", "--background-color"],
    ["--ground-image", "--background-image"],
    ["--hover", "--surface-hover"],
    ["--ink", "--text"],
    ["--ink-2", "--text"],
    ["--muted", "--text-subtle"],
    ["--line-soft", "--border-color-subtle"],
    ["--line", "--border-color"],
    ["--line-strong", "--border-color-strong"],
    ["--control-border", "--control-border-color"],
    ["--control-border-flaeche", "--control-border-color-strong"],
    ["--control-h", "--control-height"],
    ["--accent-fg", "--accent-contrast"],
    ["--accent-ink", "--accent-text"],
    ["--accent-soft", "--accent-surface"],
    ["--accent-tint", "--accent-surface-subtle"],
    ["--warn-dot", "--warning"],
    ["--warn-ink", "--warning-text"],
    ["--warn-soft", "--warning-surface"],
    ["--danger-ink", "--danger"],
    ["--danger-soft", "--danger-surface"],
    ["--info-ink", "--info"],
    ["--info-line", "--info-border-color"],
    ["--info-soft", "--info-surface"],
    ["--finding-ink", "--finding-text"],
    ["--finding-soft", "--finding-surface"],
    ["--extracted-line", "--extracted-border-color"],
    ["--extracted-soft", "--extracted-surface"],
    ["--nav", "--nav-background-color"],
    ["--nav-active", "--nav-surface"],
    ["--nav-ink", "--nav-text"],
    ["--nav-ink-strong", "--nav-text-strong"],
    ["--nav-control-border", "--nav-control-border-color"],
    ["--brand", "--nav-accent"],
    ["--focus", "--focus-ring-color"],
    ["--surface-blur", "--overlay-backdrop-filter"],
    ["--link-decoration", "--link-decoration-line"],
    ["--card-border", "--card-border-color"],
  ])("nennt für %s den Namen %s", (alt, neu) => {
    const zeilen = veralteteVariablen(`:root { ${alt}: inherit }`);
    expect(zeilen.map((zeile) => zeile.match(/--[\w-]+/g)?.slice(0, 2))).toEqual([[alt, neu]]);
  });

  it("sagt dazu, was sich über den Namen hinaus ändert", () => {
    expect(veralteteVariablen(":root { --card-border: 1px solid red; --focus: red; --ink-2: red }")).toEqual([
      "betreiber.css: --card-border wirkt nicht mehr und heißt jetzt --card-border-color, nur noch mit der Farbe, ohne Breite und Linienart (ohne Rand: transparent).",
      "betreiber.css: --focus wirkt nicht mehr und heißt jetzt --focus-ring-color, für den aktiven Reiter --tab-indicator-color.",
      "betreiber.css: --ink-2 wirkt nicht mehr und entfällt, für Schrift gelten --text und --text-subtle.",
    ]);
  });

  it("meldet weder neue Namen noch Namen, die nur so anfangen, noch Kommentare", () => {
    const neu = ":root { --nav-width: 1px; --line-height: 1; --background-color: red; --nav-background-color: red; --mein--ink: red } .a--hover { color: red }";
    expect(veralteteVariablen(`/* früher --ink: red */ ${neu}`)).toEqual([]);
  });

  it("liest ein nicht geschlossenes /* wie der Browser als Kommentar bis zum Ende", () => {
    expect(veralteteVariablen(":root { --ground: red }\n/* früher --ink: red")).toEqual([
      "betreiber.css: --ground wirkt nicht mehr und heißt jetzt --background-color.",
    ]);
  });

  it("hält den Start auch bei vielen nicht geschlossenen /* nicht auf", () => {
    const css = "/* ".repeat((256 * 1024) / 3);
    const beginn = performance.now();
    expect(veralteteVariablen(css)).toEqual([]);
    expect(performance.now() - beginn).toBeLessThan(1000);
  });

  it("verweist nur auf Namen, die styles.css setzt, und keiner davon gilt selbst als alt", () => {
    const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    const gesetzt = new Set(Array.from(css.matchAll(/(--[\w-]+)\s*:/g), (m) => m[1]!));
    const ziele = Object.values(NACHFOLGER).flatMap((text) => text.match(/--[\w-]+/g) ?? []);
    expect(ziele.filter((name) => !gesetzt.has(name))).toEqual([]);
    expect(ziele.filter((name) => name in NACHFOLGER)).toEqual([]);
    expect(Object.keys(NACHFOLGER).filter((name) => gesetzt.has(name))).toEqual([]);
  });
});
