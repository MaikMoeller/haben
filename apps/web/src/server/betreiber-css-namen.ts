/** Bis v0.20 zugesagte Variablen für `betreiber.css` und was sie ablöst (#4540); die alten Namen wirken nicht mehr */
export const NACHFOLGER: Readonly<Record<string, string>> = {
  "--ground": "heißt jetzt --background-color",
  "--ground-image": "heißt jetzt --background-image",
  "--hover": "heißt jetzt --surface-hover",
  "--ink": "heißt jetzt --text",
  "--ink-2": "entfällt, für Schrift gelten --text und --text-subtle",
  "--muted": "heißt jetzt --text-subtle",
  "--line": "heißt jetzt --border-color",
  "--line-soft": "heißt jetzt --border-color-subtle",
  "--line-strong": "heißt jetzt --border-color-strong",
  "--control-border": "heißt jetzt --control-border-color",
  "--control-border-flaeche": "heißt jetzt --control-border-color-strong",
  "--control-h": "heißt jetzt --control-height",
  "--accent-fg": "heißt jetzt --accent-contrast",
  "--accent-ink": "heißt jetzt --accent-text",
  "--accent-soft": "heißt jetzt --accent-surface",
  "--accent-tint": "heißt jetzt --accent-surface-subtle",
  "--warn-dot": "heißt jetzt --warning",
  "--warn-ink": "heißt jetzt --warning-text",
  "--warn-soft": "heißt jetzt --warning-surface",
  "--danger-ink": "heißt jetzt --danger",
  "--danger-soft": "heißt jetzt --danger-surface",
  "--info-ink": "heißt jetzt --info",
  "--info-line": "heißt jetzt --info-border-color",
  "--info-soft": "heißt jetzt --info-surface",
  "--finding-ink": "heißt jetzt --finding-text",
  "--finding-soft": "heißt jetzt --finding-surface",
  "--extracted-line": "heißt jetzt --extracted-border-color",
  "--extracted-soft": "heißt jetzt --extracted-surface",
  "--nav": "heißt jetzt --nav-background-color",
  "--nav-active": "heißt jetzt --nav-surface",
  "--nav-ink": "heißt jetzt --nav-text",
  "--nav-ink-strong": "heißt jetzt --nav-text-strong",
  "--nav-control-border": "heißt jetzt --nav-control-border-color",
  "--brand": "heißt jetzt --nav-accent",
  "--focus": "heißt jetzt --focus-ring-color, für den aktiven Reiter --tab-indicator-color",
  "--surface-blur": "heißt jetzt --overlay-backdrop-filter",
  "--link-decoration": "heißt jetzt --link-decoration-line",
  "--card-border": "heißt jetzt --card-border-color, nur noch mit der Farbe, ohne Breite und Linienart (ohne Rand: transparent)",
};

/** Eine Zeile fürs Log je altem Namen, ob gesetzt oder mit var() gelesen; Kommentare zählen nicht */
export function veralteteVariablen(css: string): string[] {
  const namen = css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "").matchAll(/(?<![\w-])--[\w-]+/g);
  return [...new Set(Array.from(namen, ([name]) => name))].flatMap((name) =>
    Object.hasOwn(NACHFOLGER, name) ? [`betreiber.css: ${name} wirkt nicht mehr und ${NACHFOLGER[name]}.`] : [],
  );
}
