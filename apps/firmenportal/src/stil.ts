import { contrast, inkOnAccent } from "@haben/core";
import { GEWICHTE } from "./schrift.ts";

/*
 * Stylesheet des Firmenportals: Farben aus DESIGN.md (Wald, hell und dunkel nach dem Gerät), Abstände auf dem 4px-Raster,
 * Schriftgrößen 13, 14, 16, 18 und 24px. Die Firmen stehen als ganze Zeilen wie die Menüpunkte in Haben.
 */

const schriften = GEWICHTE.map(
  (g) =>
    `@font-face { font-family: "IBM Plex Sans"; font-style: normal; font-weight: ${g}; font-display: swap; src: url("/schrift/plex-${g}.woff2") format("woff2"); }`,
).join("\n");

export const STIL = `${schriften}
:root {
  color-scheme: light dark;
  --text: #16211c; --text-subtle: #56625c; --background-color: #f4f5f2; --surface: #ffffff; --border-color: #dde2de; --border-color-subtle: #eef0ee;
  --accent: #1f6f5c; --accent-contrast: #fff;
  /* Töne aus dem Akzent wie in Haben (#4540) */
  --accent-hover: color-mix(in srgb, var(--accent) 75%, black); --accent-text: color-mix(in srgb, var(--accent) 80%, black);
  --accent-surface: color-mix(in srgb, var(--accent) 12%, var(--surface));
  --nav-accent: #3fa284; --info: #1d4e89; --info-surface: #e6eef8; --danger: #9b1c1c; --danger-surface: #fbe4e4; --warning-text: #8a3f05;
  /* Rahmen des Suchfelds wie --control-border-color in Haben (Wald): 3 : 1 auf --surface, stil.test.ts (WCAG 1.4.11, #2234) */
  --control-border-color: #87908b;
  --firma-hover: var(--border-color-subtle); --sans: "IBM Plex Sans", system-ui, sans-serif; --control-height: 40px; --shadow-xs: 0 1px 2px rgb(0 0 0 / 0.05); --fade: 0.15s ease;
}
@media (prefers-color-scheme: dark) {
  :root {
    --text: #f4f4f5; --text-subtle: #a1a1aa; --background-color: #111113; --surface: #1a1a1d; --border-color: #2c2c31; --border-color-subtle: #232327; --control-border-color: #66666b;
    --accent: #4cc29a; --accent-contrast: #111113;
    --accent-hover: color-mix(in srgb, var(--accent) 75%, white); --accent-text: color-mix(in srgb, var(--accent) 75%, white);
    --accent-surface: color-mix(in srgb, var(--accent) 28%, black);
    --info: #a3c4ee; --info-surface: #1a2536; --danger: #f2a8a8; --danger-surface: #371d1e; --warning-text: #f0bd8c; --shadow-xs: 0 1px 2px rgb(0 0 0 / 0.3);
    /* Ganze Zeilen sind der einzige Inhalt der Karte: #232327 auf #1a1a1d wäre kaum zu sehen (Rückmeldung in #1006) */
    --firma-hover: var(--border-color);
  }
}
@media (pointer: coarse) { :root { --control-height: 44px; } }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; background: var(--background-color); color: var(--text); font-family: var(--sans); font-size: 14px; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.portal { max-width: 480px; margin: 0 auto; padding: 48px 16px; display: flex; flex-direction: column; gap: 24px; }
/* Eingerückt um Rand und Innenabstand der Karte (1 + 24px): Marke, Überschrift, Kacheln und Fuß auf einer Linie */
.marke { display: flex; align-items: center; gap: 12px; padding-left: 25px; font-size: 18px; font-weight: 600; }
.marke-ort { color: var(--text-subtle); font-weight: 500; }
.zeichen { display: inline-grid; place-items: center; width: 40px; height: 40px; border-radius: 8px; background: var(--nav-accent); color: #fff; font-size: 20px; }
.karte { display: flex; flex-direction: column; align-items: flex-start; gap: 16px; padding: 24px; background: var(--surface); border: 1px solid var(--border-color); border-radius: 12px; box-shadow: var(--shadow-xs); }
.kopf { display: flex; flex-direction: column; gap: 4px; }
h1 { margin: 0; font-size: 24px; font-weight: 600; }
p { margin: 0; line-height: 1.5; }
.muted { color: var(--text-subtle); }
.klein { font-size: 13px; }
.meldung { padding: 8px 12px; border-radius: 8px; background: var(--danger-surface); color: var(--danger); }
.hinweis { padding: 8px 12px; border-radius: 8px; background: var(--info-surface); color: var(--info); }
.btn { display: inline-flex; align-items: center; justify-content: center; min-height: var(--control-height); padding: 0 16px; border: 1px solid var(--border-color); border-radius: 8px; background: var(--surface); color: var(--text); font: inherit; font-weight: 500; text-decoration: none; cursor: pointer; box-shadow: var(--shadow-xs); transition: background var(--fade); }
.btn:hover { background: var(--border-color-subtle); }
.btn-primary { background: var(--accent); border-color: var(--accent); color: var(--accent-contrast); }
.btn-primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
.firmen { list-style: none; margin: 0 -12px; padding: 0; width: calc(100% + 24px); display: flex; flex-direction: column; gap: 4px; }
.firma { display: flex; align-items: center; gap: 12px; min-height: 52px; padding: 8px 12px; border-radius: 8px; color: var(--text); font-size: 16px; font-weight: 500; text-decoration: none; transition: background var(--fade); }
.firma:hover { background: var(--firma-hover); }
.firma:focus-visible { outline-offset: -2px; }
.firma-zeichen { flex-shrink: 0; display: inline-grid; place-items: center; width: 32px; height: 32px; border-radius: 8px; background: var(--accent-surface); color: var(--accent-text); font-weight: 600; }
/* Logo der Firma (#1036): das Bild selbst als Kachel wie .brand-logo in Haben (DESIGN.md), mit Kante gegen die weiße Karte */
.firma-logo { display: block; padding: 3px; background: #fff; object-fit: contain; box-shadow: inset 0 0 0 1px var(--border-color); }
.firma-name { flex: 1; min-width: 0; overflow-wrap: break-word; hyphens: auto; }
/* Überfällige Rechnungen und nächste Frist unter dem Namen (#4220); die Kachel steht dann neben dem Namen statt in der Mitte */
.firma-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; padding-top: 4px; }
.firma-zeichen:has(+ .firma-text) { align-self: flex-start; }
.firma-angaben { display: flex; flex-direction: column; font-size: 13px; font-weight: 400; line-height: 1.5; overflow-wrap: break-word; text-wrap: pretty; }
.firma-angabe { color: var(--text-subtle); }
.firma-warnung { color: var(--warning-text); }
.firma-pfeil { flex-shrink: 0; color: var(--text-subtle); transition: transform var(--fade); }
.firma:hover .firma-pfeil { transform: translateX(2px); color: var(--text); }
.fuss { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; width: 100%; padding-top: 16px; border-top: 1px solid var(--border-color-subtle); }
.fuss .muted { min-width: 0; overflow-wrap: anywhere; }
/* „Abmelden“ bleibt rechts, auch wenn der Fuß am Handy umbricht; die Karte verhält sich wie ein Dialog */
.fuss form { margin-left: auto; }
.aktionen { display: flex; justify-content: flex-end; width: 100%; }
.suche { display: flex; gap: 8px; width: 100%; }
.suche input { flex: 1; min-width: 0; min-height: var(--control-height); padding: 0 12px; border: 1px solid var(--control-border-color); border-radius: 8px; background: var(--surface); color: var(--text); font: inherit; }
.suche input:focus-visible { outline: none; border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
@media (prefers-reduced-motion: reduce) { .firma-pfeil, .btn, .firma { transition: none; } }
`;

/** Flächen der Karte (--surface) hell und dunkel; eine Kachel, die sich davon nicht mit 3 : 1 abhebt, bekommt eine Kante */
const KARTE = { hell: "#FFFFFF", dunkel: "#1A1A1D" } as const;
const KANTE = "box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text) 40%, transparent);";

/**
 * Farben der Kacheln (#1036) als eigenes Stylesheet, weil die CSP nur Stylesheets des Firmenportals zulässt
 * (kein style-Attribut): je Farbe der übergebenen Firmen eine Klasse, Schrift schwarz oder weiß wie das „H“ in
 * Haben. Das Firmenportal gibt es nur einer Sitzung, mit den Firmen, die sie sieht.
 */
export function farbStil(firmen: readonly { farbe: string | null }[]): string {
  const farben = [...new Set(firmen.flatMap((f) => (f.farbe ? [f.farbe] : [])))];
  const regel = (farbe: string, schema: keyof typeof KARTE) => (contrast(farbe, KARTE[schema]) < 3 ? KANTE : "box-shadow: none;");
  const klasse = (farbe: string) => `.firma-zeichen.farbe-${farbe.slice(1)}`;
  const hell = farben.map((f) => `${klasse(f)} { background: ${f}; color: ${inkOnAccent(f)}; ${regel(f, "hell")} }`);
  const dunkel = farben.map((f) => `  ${klasse(f)} { ${regel(f, "dunkel")} }`);
  return farben.length === 0 ? "" : `${hell.join("\n")}\n@media (prefers-color-scheme: dark) {\n${dunkel.join("\n")}\n}\n`;
}
