import { type ImageType, type PageText, PdfError, type PdfReader, type SearchResult } from "@speicherstadt/pdf";
import { bildbreite, type SeitenAngaben, type SeitenGrund } from "../../../lib/belegseiten.ts";

/*
 * Seiten eines PDF-Belegs für die Vorschau (#2155): je Seite ein Bild und die Wörter mit ihrer Lage, aus dem Baustein
 * @speicherstadt/pdf. Das PDF liest dort ein eigener Prozess mit Zeit- und Speichergrenze (MuPDF als WebAssembly), nie
 * der Server; der Browser bekommt nur Bilder und Text. Fertiges bleibt im Speicher: Der Schlüssel ist die Prüfsumme,
 * die Datei dazu ändert sich nicht.
 */

const BILDER_BYTES = 64 * 1024 * 1024;
/** So viel wiegt ein gemerkter Fehlschlag unter den Bildern: Sonst wöge er nichts und fiele nie heraus */
const FEHLSCHLAG_BYTES = 1024;
const TEXTE_HOECHSTENS = 300;
const ANGABEN_HOECHSTENS = 500;
/** Genug für die Fundstellen der ersten zehn Seiten und die sichtbaren Blätter. Der Leser hat insgesamt 100 Warteplätze. */
const AUFTRAEGE_JE_NUTZER = 16;

type Seitenergebnis<T> = T | null | "ausgelastet";
/** So lange gilt, dass eine Seite die Zeitgrenze reißt. Danach ein neuer Versuch: Der Rechner kann nur beschäftigt gewesen sein */
const ZEITGRENZE_GEMERKT_MS = 10 * 60_000;

export type Seitentext = PageText;

/** Das Bild einer Seite: ein PNG oder, wo ein JPEG deutlich kleiner ist (Scan, Foto, Seite mit Foto), ein JPEG */
export interface Seitenbild {
  bytes: Uint8Array;
  typ: ImageType;
}

type Leser = Pick<PdfReader, "info" | "pageImage" | "pageText" | "search">;
type Laden = () => Promise<Uint8Array>;

const GRUENDE: Partial<Record<PdfError["code"], SeitenGrund>> = {
  unreadable: "unlesbar",
  page: "unlesbar",
  password: "passwort",
  "too-large": "aufwand",
  timeout: "aufwand",
  memory: "aufwand",
};

/**
 * Die Meldung eines PdfError nennt nie Inhalt der Datei; alles andere gilt als Störung: die Datei fehlt im Speicher, der
 * Prozess brach ab, oder beim Leser warten schon zu viele Aufträge (`busy`)
 */
const grundVon = (fehler: unknown): SeitenGrund => (fehler instanceof PdfError ? (GRUENDE[fehler.code] ?? "stoerung") : "stoerung");

/** Bis wann ein Fehlschlag gemerkt bleibt: einer an der Zeitgrenze eine Weile, was an der Datei liegt, ohne Ende */
const gemerktBis = (fehler: unknown): number =>
  fehler instanceof PdfError && fehler.code === "timeout" ? Date.now() + ZEITGRENZE_GEMERKT_MS : Number.POSITIVE_INFINITY;

/**
 * Eine Störung steht im Log, sonst erfährt sie niemand: Der Browser zeigt nur „Erneut versuchen“. Genannt werden, was
 * gelesen werden sollte (Art, Prüfsumme der Datei, Seite), und der Fehler (beim Baustein ein fester Text mit Code), nie
 * etwas aus der Datei. Der Code steht als eigenes Feld da: Von einem Fehler gibt der Logger nur Name, Meldung und Stack
 * aus (log.ts). Dass der Leser beim Herunterfahren geschlossen wurde, ist keine Störung.
 */
function meldeStoerung(fehler: unknown, felder: Record<string, unknown>): void {
  if (grundVon(fehler) !== "stoerung" || (fehler instanceof PdfError && fehler.code === "closed")) return;
  const code = fehler instanceof PdfError ? { code: fehler.code } : {};
  console.warn("Belegvorschau: PDF nicht gelesen", { ...felder, ...code, error: fehler });
}

/**
 * Zuletzt Benutztes bleibt, bis `grenze` überschritten ist (Anzahl oder Summe von `gewicht`); das Älteste fällt weg.
 * Ein Eintrag mit Frist (`bis`, Millisekunden wie Date.now()) fällt danach von selbst weg.
 */
function merker<T>(grenze: number, gewicht: (wert: T) => number = () => 1) {
  const eintraege = new Map<string, { wert: T; bis: number }>();
  let summe = 0;
  const entfernen = (schluessel: string, eintrag: { wert: T }) => {
    eintraege.delete(schluessel);
    summe -= gewicht(eintrag.wert);
  };
  const gueltig = (schluessel: string) => {
    const eintrag = eintraege.get(schluessel);
    if (!eintrag || eintrag.bis > Date.now()) return eintrag;
    entfernen(schluessel, eintrag);
    return undefined;
  };
  return {
    hat: (schluessel: string) => gueltig(schluessel) !== undefined,
    lesen(schluessel: string): T | undefined {
      const eintrag = gueltig(schluessel);
      if (eintrag) {
        eintraege.delete(schluessel);
        eintraege.set(schluessel, eintrag);
      }
      return eintrag?.wert;
    },
    merken(schluessel: string, wert: T, bis = Number.POSITIVE_INFINITY) {
      const alt = eintraege.get(schluessel);
      if (alt) entfernen(schluessel, alt);
      eintraege.set(schluessel, { wert, bis });
      summe += gewicht(wert);
      for (const [aeltester, eintrag] of eintraege) {
        if (summe <= grenze || aeltester === schluessel) break;
        entfernen(aeltester, eintrag);
      }
    },
  };
}

export interface Belegseiten {
  angaben: (sha256: string, laden: Laden) => Promise<SeitenAngaben>;
  /** Bild der Seite in einer der BILDBREITEN; null, wenn sich die Seite nicht darstellen lässt */
  bild: (sha256: string, laden: Laden, seite: number, breite: number) => Promise<Seitenergebnis<Seitenbild>>;
  /** Null, wenn sich die Seite nicht lesen lässt; eine Seite ohne Text (Scan) hat keine Zeilen */
  text: (sha256: string, laden: Laden, seite: number) => Promise<Seitenergebnis<Seitentext>>;
  /** Fundstellen eines Textes im ganzen PDF; null, wenn es sich nicht lesen lässt. Höchstens 256 Zeichen, sonst RangeError */
  suche: (sha256: string, laden: Laden, text: string) => Promise<Seitenergebnis<SearchResult>>;
}

export function belegseiten(leser: Leser): (nutzer: string) => Belegseiten {
  const angaben = merker<SeitenAngaben>(ANGABEN_HOECHSTENS);
  // Auch was sich nicht darstellen ließ (null): Ein PDF, das an einer Grenze scheitert, scheitert wieder daran
  const bilder = merker<Seitenbild | null>(BILDER_BYTES, (bild) => bild?.bytes.byteLength ?? FEHLSCHLAG_BYTES);
  const texte = merker<Seitentext | null>(TEXTE_HOECHSTENS);
  /** Was gerade läuft; eine zweite Anfrage nach demselben wartet mit, statt den Prozess noch einmal zu beschäftigen */
  const unterwegs = new Map<string, Promise<unknown>>();

  const anzahl = new Map<string, number>();
  function einmal<T>(nutzer: string, schluessel: string, beiAuslastung: T, arbeit: () => Promise<T>): Promise<T> {
    const laeuft = unterwegs.get(schluessel) as Promise<T> | undefined;
    if (laeuft) return laeuft;
    const offen = anzahl.get(nutzer) ?? 0;
    if (offen >= AUFTRAEGE_JE_NUTZER) return Promise.resolve(beiAuslastung);
    anzahl.set(nutzer, offen + 1);
    const neu = arbeit().finally(() => {
      unterwegs.delete(schluessel);
      const rest = anzahl.get(nutzer)! - 1;
      if (rest === 0) anzahl.delete(nutzer);
      else anzahl.set(nutzer, rest);
    });
    unterwegs.set(schluessel, neu);
    return neu;
  }

  /** Eine Seite: aus dem Merker, sonst vom Leser. Eine Störung merkt sich niemand, der nächste Aufruf versucht es neu */
  async function seite<T>(
    nutzer: string,
    gemerkt: ReturnType<typeof merker<T | null>>,
    schluessel: string,
    lesen: () => Promise<T>,
  ): Promise<Seitenergebnis<T>> {
    if (gemerkt.hat(schluessel)) return gemerkt.lesen(schluessel) ?? null;
    return einmal<Seitenergebnis<T>>(nutzer, schluessel, "ausgelastet", async () => {
      try {
        const wert = await lesen();
        gemerkt.merken(schluessel, wert);
        return wert;
      } catch (fehler) {
        if (grundVon(fehler) !== "stoerung") gemerkt.merken(schluessel, null, gemerktBis(fehler));
        // Der Schlüssel nennt Art, Prüfsumme und Seite
        meldeStoerung(fehler, { seite: schluessel });
        return fehler instanceof PdfError && fehler.code === "busy" ? "ausgelastet" : null;
      }
    });
  }

  return (nutzer) => ({
    async angaben(sha256, laden) {
      const gemerkt = angaben.lesen(sha256);
      if (gemerkt) return gemerkt;
      return einmal<SeitenAngaben>(nutzer, `angaben:${sha256}`, { ok: false, grund: "ausgelastet" }, async (): Promise<SeitenAngaben> => {
        try {
          const { pages, sizes } = await leser.info({ key: sha256, load: laden });
          const ergebnis: SeitenAngaben = { ok: true, seiten: pages, groessen: sizes.map((s) => ({ breite: s.width, hoehe: s.height })) };
          angaben.merken(sha256, ergebnis);
          return ergebnis;
        } catch (fehler) {
          meldeStoerung(fehler, { seite: `angaben:${sha256}` });
          if (fehler instanceof PdfError && fehler.code === "busy") return { ok: false, grund: "ausgelastet" };
          const ergebnis: SeitenAngaben = { ok: false, grund: grundVon(fehler) };
          if (ergebnis.grund !== "stoerung") angaben.merken(sha256, ergebnis, gemerktBis(fehler));
          return ergebnis;
        }
      });
    },
    bild: (sha256, laden, nr, breite) =>
      seite(nutzer, bilder, `bild:${sha256}:${nr}:${bildbreite(breite)}`, async () => {
        const { bytes, type } = await leser.pageImage({ key: sha256, load: laden }, nr, bildbreite(breite));
        return { bytes, typ: type };
      }),
    text: (sha256, laden, nr) => seite(nutzer, texte, `text:${sha256}:${nr}`, () => leser.pageText({ key: sha256, load: laden }, nr)),
    // Nicht gemerkt: Jede Eingabe in das Suchfeld ist ein neuer Text, und einen Fehlschlag am PDF merken schon die Angaben
    suche: (sha256, laden, text) =>
      einmal<Seitenergebnis<SearchResult>>(nutzer, `suche:${sha256}:${text}`, "ausgelastet", async () => {
        try {
          return await leser.search({ key: sha256, load: laden }, text);
        } catch (fehler) {
          if (fehler instanceof RangeError) throw fehler;
          meldeStoerung(fehler, { seite: `suche:${sha256}` });
          return fehler instanceof PdfError && fehler.code === "busy" ? "ausgelastet" : null;
        }
      }),
  });
}
