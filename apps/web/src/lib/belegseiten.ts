/*
 * Seitenvorschau eines Belegs (#2155): was Server und Browser gemeinsam brauchen. Zoom, Drehen und Seiten rechnet der
 * Viewer aus @speicherstadt/pdf.
 */

/** So viele Seiten zeigt die Vorschau; für den Rest steht dort „Öffnen“ */
export const SEITEN_HOECHSTENS = 50;
/** Breiten der Seitenbilder in Pixeln. Der Browser wählt nach Anzeige und Zoom (`srcset`), andere Breiten gibt es nicht */
export const BILDBREITEN = [600, 1000, 1600, 2400] as const;

/** So lang darf ein Suchtext in der Vorschau sein; der Leser aus @speicherstadt/pdf nimmt nicht mehr */
export const SUCHE_HOECHSTENS = 256;

/** Die nächste angebotene Breite ab der gewünschten, höchstens die größte */
export const bildbreite = (gewuenscht: number): number => BILDBREITEN.find((breite) => breite >= gewuenscht) ?? BILDBREITEN[BILDBREITEN.length - 1]!;

/**
 * Warum es keine Vorschau gibt: `unlesbar` (beschädigt oder kein PDF), `passwort`, `aufwand` (zu groß, zu lange oder
 * zu viel Speicher) und `stoerung` (der Prozess ließ sich nicht starten oder brach ab; ein neuer Versuch kann gelingen)
 */
export type SeitenGrund = "unlesbar" | "passwort" | "aufwand" | "stoerung" | "ausgelastet";

export interface Seitengroesse {
  /** In Punkt (1/72 Zoll), bei einem Bild in Pixeln: Es zählt nur das Verhältnis */
  breite: number;
  hoehe: number;
}

export type SeitenAngaben = { ok: true; seiten: number /** Höchstens SEITEN_HOECHSTENS */; groessen: Seitengroesse[] } | { ok: false; grund: SeitenGrund };

export const SEITEN_MELDUNG: Record<SeitenGrund, string> = {
  unlesbar: "Die Datei lässt sich nicht als PDF lesen. Sie ist beschädigt oder kein PDF.",
  passwort: "Das PDF ist mit einem Passwort geschützt. Die Vorschau kann es nicht öffnen.",
  aufwand: "Das PDF ist für die Vorschau zu groß oder zu aufwendig.",
  stoerung: "Die Vorschau ließ sich nicht erzeugen.",
  ausgelastet: "Die Vorschau ist gerade ausgelastet.",
};

export const ARCHIV_SEITENQUELLEN = ["altbeleg", "auftrag"] as const;
export type ArchivSeitenquelle = (typeof ARCHIV_SEITENQUELLEN)[number];

/** Ohne Archivquelle verwendet die URL wie bisher die Belegablage. */
export function seitenbildUrl(id: string, seite: number, breite: number, archiv?: ArchivSeitenquelle): string {
  const basis = `/api/belegseite/${id}/${seite}?breite=${breite}`;
  return archiv ? `${basis}&archiv=${archiv}` : basis;
}

/** Seite der Datei beim Übernehmen, die noch kein Beleg ist (#3753) */
export function uebernahmeseiteUrl(datei: string, seite: number, breite: number): string {
  return `/api/uebernahmeseite/${datei}/${seite}?breite=${breite}`;
}

/** Lädt Text oder Fundstellen nach, wenn die Vorschau wieder Platz hat. Beim Verlassen endet auch ein wartender Versuch. */
export function ladeVorschaudaten<T extends object>(laden: () => Promise<T | null | "ausgelastet">, fertig: (wert: T | null) => void): () => void {
  let gilt = true;
  let timer: ReturnType<typeof setTimeout>;
  let pause = 500;
  async function versuch() {
    const antwort = await laden().catch(() => null);
    if (!gilt) return;
    if (antwort === "ausgelastet") {
      timer = setTimeout(versuch, pause);
      pause = Math.min(8000, pause * 2);
    } else fertig(antwort);
  }
  void versuch();
  return () => {
    gilt = false;
    clearTimeout(timer);
  };
}
