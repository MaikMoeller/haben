import type { Taste } from "./tastatur.ts";

/**
 * Alle Tastenkürzel an einer Stelle (#2453). Ein Bauteil meldet seine Gruppe mit `useTastenkuerzel` (lib/use-tastenkuerzel.ts)
 * an: Der Hook hängt die Aktionen an die Tasten und zeigt die Gruppe in der Übersicht („?“ oder „Tastenkürzel anzeigen“ in
 * der Suche), solange das Bauteil auf der Seite steht. Knöpfe nehmen `title` und `aria-keyshortcuts` aus denselben
 * Konstanten, ein Test gleicht alles mit `docs/barrierefreiheit.md` ab. Wer ein Kürzel hinzufügt, trägt es hier ein
 * (DESIGN.md, Tastenkürzel).
 */

/** Öffnet die Schnellsuche von jeder Seite; angezeigt in der Navigation */
export const PALETTE_KUERZEL: readonly Taste[] = ["mod", "K"];
export const PALETTE_ALT_KUERZEL: readonly Taste[] = ["/"];
/** Seitenleiste ein- und ausklappen, wie in VS Code; B liegt auf ISO-DE ohne Umschalt */
export const EINKLAPP_KUERZEL: readonly Taste[] = ["mod", "B"];
/** Bucht den Beleg, auch aus einem Eingabefeld */
export const BUCHEN_KUERZEL: readonly Taste[] = ["mod", "Enter"];
/**
 * Öffnet die Übersicht. Wie `/` für die Suche zählt das Zeichen, nicht die Taste: auf ISO-DE Umschalt+ß, auf US Umschalt+/.
 * Die Ausnahme von der Regel „ohne Umschalt“ ist in DESIGN.md festgehalten; `?` ist die übliche Taste für die Hilfe.
 */
export const UEBERSICHT_KUERZEL: readonly Taste[] = ["?"];

/** Auszeichnung in Textfeldern mit den Knöpfen F, K, U (FormattedTextarea); dort ist Strg+B fett, nicht die Seitenleiste */
export const FETT_KUERZEL: readonly Taste[] = ["mod", "B"];
export const KURSIV_KUERZEL: readonly Taste[] = ["mod", "I"];
export const UNTERSTRICHEN_KUERZEL: readonly Taste[] = ["mod", "U"];

export interface Tastenkuerzel {
  /** Eine oder mehrere gleichwertige Varianten, etwa `J` und `→` */
  tasten: readonly (readonly Taste[])[];
  text: string;
  /** Wirkt auch aus einem Eingabefeld; nur für Varianten mit `mod`, ein einzelnes Zeichen tippt dort immer */
  imFeld?: true;
  /** Wirkt auch über einem offenen Dialog; die Aktion entscheidet dann selbst (die Suche schließt sich mit ihrem Kürzel) */
  imDialog?: true;
  /** Das Bauteil wertet die Taste selbst aus (onKeyDown am Feld); `useTastenkuerzel` meldet das Kürzel nur an */
  nurAnzeigen?: true;
}

/**
 * Kürzel, die ein Bauteil mit `useTastenkuerzel` anmeldet. Gruppen mit demselben Titel stehen in der Übersicht in einem
 * Abschnitt, so teilen sich mehrere Bauteile einer Seite eine Überschrift. `doku` ist die erste Spalte der Zeile in der
 * Tabelle „Seite | Kürzel“ in docs/barrierefreiheit.md; die globalen stehen dort in der Tabelle „Taste | Wirkung“.
 */
export interface KuerzelGruppe {
  titel: string;
  doku?: string;
  kuerzel: Readonly<Record<string, Tastenkuerzel>>;
}

/** Überschrift der Kürzel, die auf jeder Seite wirken */
export const GLOBAL = "Global";
const BANK = { titel: "Bankabgleich", doku: "[Bankabgleich]" };
const BELEG = { titel: "Beleg prüfen", doku: "[Beleg prüfen]" };

export const BANK_ZUORDNEN_GRUPPE = {
  ...BANK,
  kuerzel: { zuordnen: { tasten: [["Enter"]], text: "Umsatz zuordnen" } },
} as const satisfies KuerzelGruppe;

export const BANK_WECHSEL_GRUPPE = {
  ...BANK,
  kuerzel: {
    naechster: { tasten: [["J"]], text: "nächster Umsatz" },
    voriger: { tasten: [["K"]], text: "voriger Umsatz" },
  },
} as const satisfies KuerzelGruppe;

export const BANK_BESTAETIGEN_GRUPPE = {
  ...BANK,
  kuerzel: { bestaetigen: { tasten: [["Enter"]], text: "Vorschlag des gewählten Umsatzes bestätigen, mit dem Fokus auf seiner Zeile" } },
} as const satisfies KuerzelGruppe;

export const BANK_MARKIEREN_GRUPPE = {
  ...BANK,
  kuerzel: { markieren: { tasten: [["Leertaste"]], text: "Umsatz mit bestätigbarem Vorschlag zum gemeinsamen Bestätigen markieren" } },
} as const satisfies KuerzelGruppe;

export const BELEG_WECHSEL_GRUPPE = {
  ...BELEG,
  kuerzel: {
    naechster: { tasten: [["J"], ["→"]], text: "nächster Beleg" },
    voriger: { tasten: [["K"], ["←"]], text: "voriger Beleg" },
    liste: { tasten: [["Esc"]], text: "zurück zur Liste" },
  },
} as const satisfies KuerzelGruppe;

export const BELEG_BUCHEN_GRUPPE = {
  ...BELEG,
  kuerzel: { buchen: { tasten: [BUCHEN_KUERZEL], text: "Beleg buchen", imFeld: true } },
} as const satisfies KuerzelGruppe;

/** Textfelder mit Auszeichnung (Belegtexte, Artikel, Textbausteine, Fußzeile) melden sie an, solange eines auf der Seite steht */
export const TEXTFELD_GRUPPE = {
  titel: "In Textfeldern mit F, K, U",
  doku: "[Belegtexte]",
  kuerzel: {
    fett: { tasten: [FETT_KUERZEL], text: "fett", imFeld: true, nurAnzeigen: true },
    kursiv: { tasten: [KURSIV_KUERZEL], text: "kursiv", imFeld: true, nurAnzeigen: true },
    unterstrichen: { tasten: [UNTERSTRICHEN_KUERZEL], text: "unterstrichen", imFeld: true, nurAnzeigen: true },
  },
} as const satisfies KuerzelGruppe;

/**
 * Der Viewer aus @speicherstadt/pdf zoomt mit Strg bzw. ⌘ und Plus, Minus und 0, solange der Fokus in seinen Seiten steht
 * (dort statt der ganzen Seite); er wertet die Tasten selbst aus. Die Belegansicht meldet sie an
 */
export const SEITENANSICHT_GRUPPE = {
  titel: "In der Seitenansicht eines Belegs",
  doku: "[Seitenansicht eines Belegs]",
  kuerzel: {
    heran: { tasten: [["mod", "+"]], text: "heranzoomen", nurAnzeigen: true },
    heraus: { tasten: [["mod", "-"]], text: "herauszoomen", nurAnzeigen: true },
    einpassen: { tasten: [["mod", "0"]], text: "auf Breite einpassen", nurAnzeigen: true },
  },
} as const satisfies KuerzelGruppe;

/** Ein Wort des Belegs mit der Tastatur wählen (#2289): `WortHalt` wertet die Tasten selbst aus, solange der Fokus auf einem Wort steht */
export const WORT_GRUPPE = {
  titel: SEITENANSICHT_GRUPPE.titel,
  doku: SEITENANSICHT_GRUPPE.doku,
  kuerzel: {
    wort: { tasten: [["←"], ["→"]], text: "voriges oder nächstes Wort, mit dem Fokus auf einem Wort", nurAnzeigen: true },
    zeile: { tasten: [["↑"], ["↓"]], text: "Wort in der Zeile darüber oder darunter, mit dem Fokus auf einem Wort", nurAnzeigen: true },
    uebernehmen: { tasten: [["Enter"]], text: "gewähltes Wort in das Feld übernehmen", nurAnzeigen: true },
  },
} as const satisfies KuerzelGruppe;

export const SUCHE_GRUPPE = {
  titel: GLOBAL,
  kuerzel: { oeffnen: { tasten: [PALETTE_KUERZEL, PALETTE_ALT_KUERZEL], text: "Suche öffnen", imFeld: true, imDialog: true } },
} as const satisfies KuerzelGruppe;

export const SEITENLEISTE_GRUPPE = {
  titel: GLOBAL,
  kuerzel: { einklappen: { tasten: [EINKLAPP_KUERZEL], text: "Seitenleiste ein- und ausklappen" } },
} as const satisfies KuerzelGruppe;

export const UEBERSICHT_GRUPPE = {
  titel: GLOBAL,
  kuerzel: { zeigen: { tasten: [UEBERSICHT_KUERZEL], text: "Tastenkürzel anzeigen" } },
} as const satisfies KuerzelGruppe;

/**
 * Jede Gruppe, in der Reihenfolge der Übersicht: erst die der Seite, dann die der Textfelder, zuletzt die globalen. Ein Test
 * hält fest, dass jede Gruppe hier steht, mit `useTastenkuerzel` angemeldet wird und zu docs/barrierefreiheit.md passt.
 */
export const KUERZEL_GRUPPEN: readonly KuerzelGruppe[] = [
  BANK_ZUORDNEN_GRUPPE,
  BANK_WECHSEL_GRUPPE,
  BANK_BESTAETIGEN_GRUPPE,
  BANK_MARKIEREN_GRUPPE,
  BELEG_WECHSEL_GRUPPE,
  BELEG_BUCHEN_GRUPPE,
  TEXTFELD_GRUPPE,
  SEITENANSICHT_GRUPPE,
  WORT_GRUPPE,
  SUCHE_GRUPPE,
  SEITENLEISTE_GRUPPE,
  UEBERSICHT_GRUPPE,
];

/** Abschnitt der Übersicht: alle angemeldeten Gruppen mit diesem Titel */
export interface KuerzelAbschnitt {
  titel: string;
  kuerzel: readonly Tastenkuerzel[];
}

/** Fasst Gruppen nach Titel zusammen, in der Reihenfolge von `KUERZEL_GRUPPEN`; eine Gruppe zählt einmal, auch mehrfach angemeldet */
export function abschnitte(gruppen: Iterable<KuerzelGruppe>): KuerzelAbschnitt[] {
  const gemeldet = new Set(gruppen);
  const nachTitel = new Map<string, Tastenkuerzel[]>();
  for (const gruppe of KUERZEL_GRUPPEN) {
    if (!gemeldet.has(gruppe)) continue;
    const kuerzel = nachTitel.get(gruppe.titel) ?? [];
    kuerzel.push(...Object.values(gruppe.kuerzel));
    nachTitel.set(gruppe.titel, kuerzel);
  }
  return [...nachTitel].map(([titel, kuerzel]) => ({ titel, kuerzel }));
}

/** Angemeldete Gruppen mit Zähler: Zwei Textfelder auf einer Seite melden dieselbe Gruppe an */
const angemeldet = new Map<KuerzelGruppe, number>();
const hoerer = new Set<() => void>();
const LEER: readonly KuerzelAbschnitt[] = [];
let stand = LEER;

function geaendert() {
  stand = abschnitte(angemeldet.keys());
  for (const melde of hoerer) melde();
}

/** Meldet die Kürzel eines Bauteils für die Übersicht an; die Rückgabe meldet sie wieder ab. Nur `useTastenkuerzel` ruft das auf. */
export function meldeKuerzelAn(gruppe: KuerzelGruppe): () => void {
  angemeldet.set(gruppe, (angemeldet.get(gruppe) ?? 0) + 1);
  geaendert();
  return () => {
    const rest = (angemeldet.get(gruppe) ?? 1) - 1;
    if (rest > 0) angemeldet.set(gruppe, rest);
    else angemeldet.delete(gruppe);
    geaendert();
  };
}

/** Für useSyncExternalStore: was auf der Seite gerade wirkt, als Abschnitte der Übersicht */
export const angemeldeteKuerzel = {
  abonnieren(melde: () => void): () => void {
    hoerer.add(melde);
    return () => hoerer.delete(melde);
  },
  lesen: (): readonly KuerzelAbschnitt[] => stand,
  /** Der Server kennt keine Seite; die Übersicht öffnet erst im Browser */
  aufDemServer: (): readonly KuerzelAbschnitt[] => LEER,
};

type Tastendruck = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">;

/** `event.key` zu den Namen, unter denen die Übersicht eine Taste zeigt */
const TASTEN_NAMEN: Readonly<Record<string, string>> = { Esc: "Escape", Leertaste: " ", "→": "ArrowRight", "←": "ArrowLeft", "↑": "ArrowUp", "↓": "ArrowDown" };

/**
 * Ob ein Tastendruck eine Variante trifft. `mod` gilt mit Strg und mit ⌘; ohne `mod` darf keine der beiden und kein Alt
 * gedrückt sein (AltGr meldet unter Windows Strg+Alt). Buchstaben und benannte Tasten gelten ohne Umschalt; bei einem
 * Zeichen wie `?` oder `/` zählt das Zeichen, nicht die Taste (ISO-DE: Umschalt+ß bzw. Umschalt+7; DESIGN.md, Tastenkürzel).
 */
export function passtTaste(event: Tastendruck, tasten: readonly Taste[]): boolean {
  const mod = tasten.includes("mod");
  const taste = tasten.at(-1)!;
  if (event.altKey || (event.ctrlKey || event.metaKey) !== mod) return false;
  const benannt = TASTEN_NAMEN[taste];
  const zeichen = !benannt && taste.length === 1 && taste.toLowerCase() === taste.toUpperCase();
  if (zeichen && !mod) return event.key === taste;
  return !event.shiftKey && event.key.toLowerCase() === (benannt ?? taste).toLowerCase();
}

/** Wo der Tastendruck ankommt; `useTastenkuerzel` liest das aus dem DOM */
export interface Lage {
  /** Fokus in einem Eingabefeld (`INPUT_SELECTOR`) */
  imFeld: boolean;
  /** Ein modaler Dialog steht offen */
  imDialog: boolean;
  /** Fokus in einem offenen Menü: Pfeile, Buchstaben und Esc gehören ihm */
  imMenue: boolean;
  /** Ein Bauteil hat die Taste schon verbraucht (`defaultPrevented`), etwa Esc ein Menü geschlossen */
  verbraucht: boolean;
  /** Fokus in einem Bereich, der waagrecht rollt (vergrößerter Beleg, breite Tabelle): Pfeil links und rechts rollen ihn */
  rolltQuer: boolean;
}

const PFEILE_QUER: readonly Taste[] = ["←", "→"];

/**
 * Welches Kürzel der Gruppe ein Tastendruck auslöst, als Schlüssel in `kuerzel`, sonst `null`. Im Eingabefeld wirken nur
 * Varianten mit `mod` von Kürzeln mit `imFeld`, über einem Dialog nur Kürzel mit `imDialog`. Im Menü und nach einer
 * verbrauchten Taste wirken nur Varianten mit `mod`: Strg+Enter bucht auch, wenn eine offene Auswahl Enter übernommen hat.
 * In einem Bereich, der waagrecht rollt, wirken Pfeil links und rechts nicht: Sie rollen ihn (WCAG 2.1.1).
 */
export function treffer(gruppe: KuerzelGruppe, event: Tastendruck, lage: Lage): string | null {
  for (const [name, kuerzel] of Object.entries(gruppe.kuerzel)) {
    if (kuerzel.nurAnzeigen || (lage.imDialog && !kuerzel.imDialog)) continue;
    for (const tasten of kuerzel.tasten) {
      const mod = tasten.includes("mod");
      if ((lage.imFeld && !(mod && kuerzel.imFeld)) || ((lage.imMenue || lage.verbraucht) && !mod)) continue;
      if (lage.rolltQuer && !mod && PFEILE_QUER.includes(tasten.at(-1)!)) continue;
      if (passtTaste(event, tasten)) return name;
    }
  }
  return null;
}

/** Varianten der gezeigten Kürzel, die auch im Eingabefeld wirken, ohne die der Textfelder selbst (Hinweis unter der Übersicht) */
export function imFeldTasten(gezeigt: readonly KuerzelAbschnitt[]): (readonly Taste[])[] {
  return gezeigt
    .filter((abschnitt) => abschnitt.titel !== TEXTFELD_GRUPPE.titel)
    .flatMap((abschnitt) =>
      abschnitt.kuerzel.filter((kuerzel) => kuerzel.imFeld).flatMap((kuerzel) => kuerzel.tasten.filter((tasten) => tasten.includes("mod"))),
    );
}
