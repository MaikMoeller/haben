import type { PageText } from "@speicherstadt/pdf/text-layer";
import type { PdfViewerSource } from "@speicherstadt/pdf/viewer";
import { getUebernahmeSeitentext, merkeUebernahmeDatei, sucheInUebernahmeDatei, uebernahmeDateiDa } from "../server/functions/fremdrechnung.ts";
import { geduldig, seitenInfo } from "./belegansicht.ts";
import { BILDBREITEN, SUCHE_HOECHSTENS, uebernahmeseiteUrl } from "./belegseiten.ts";

/*
 * Quelle der Belegansicht für eine Datei, die noch kein Beleg ist (#3753). Der Server merkt sie sich nur eine Weile: Die
 * Quelle fragt deshalb regelmäßig nach und schickt sie neu, wenn er sie nicht mehr hat.
 */

const NACHFRAGEN_MS = 5 * 60_000;
const KEINE_TREFFER = { hits: [], truncated: false };

/** Schon hochgeladene Dateien: Jede neue Ansicht (Spalte, „Vergrößern“, „Beleg“) fragt nur, ob der Server sie noch hat */
const hochgeladen = new WeakMap<File, Awaited<ReturnType<typeof merkeUebernahmeDatei>>>();

type Groesse = { width: number; height: number };

export function uebernahmeQuelle(
  datei: File,
  gemessen: (info: { pages: number; sizes: Groesse[] }) => void,
  ende: AbortSignal,
  mitSuche: boolean,
): PdfViewerSource {
  // let: die Kennung gibt erst der Server beim Hochladen, `imageUrl` liest sie ohne Warten
  let kennung = "";
  const groessen: Groesse[] = [];
  async function merke() {
    const form = new FormData();
    form.set("file", datei);
    const antwort = await merkeUebernahmeDatei({ data: form });
    if (antwort.angaben.ok) hochgeladen.set(datei, antwort);
    kennung = antwort.datei;
    return antwort.angaben;
  }
  /** Die Angaben der Datei; hochgeladen wird nur, was der Server nicht (mehr) hat */
  async function angabenZurDatei() {
    const bekannt = hochgeladen.get(datei);
    if (!bekannt || !(await uebernahmeDateiDa({ data: { datei: bekannt.datei } }))) return merke();
    kennung = bekannt.datei;
    return bekannt.angaben;
  }
  /** Fehlt die Datei auf dem Server, einmal neu schicken und noch einmal fragen */
  async function mitDatei<T>(frage: () => Promise<T | "fehlt">): Promise<T | null> {
    const erste = await frage();
    if (erste !== "fehlt") return erste;
    await merke();
    const zweite = await frage();
    return zweite === "fehlt" ? null : zweite;
  }
  async function halten() {
    if (kennung && !(await uebernahmeDateiDa({ data: { datei: kennung } }))) await merke();
  }
  // let: höchstens eine Nachfrage zugleich, sonst ginge die Datei je Seite einmal neu hoch
  let nachfrage: Promise<void> | null = null;
  function nachsehen() {
    if (nachfrage) return;
    // Scheitert es, fragt der nächste Anlass wieder; die Seiten melden ihren Fehler selbst
    nachfrage = halten()
      .catch(() => {})
      .finally(() => {
        nachfrage = null;
      });
  }
  function nachfragen() {
    if (document.visibilityState === "visible") nachsehen();
  }
  const takt = setInterval(nachfragen, NACHFRAGEN_MS);
  document.addEventListener("visibilitychange", nachfragen, { signal: ende });
  ende.addEventListener("abort", () => clearInterval(takt), { once: true });

  return {
    info: async () => {
      const info = seitenInfo(await angabenZurDatei().catch(() => ({ ok: false as const, grund: "stoerung" as const })));
      groessen.splice(0, groessen.length, ...info.sizes);
      gemessen(info);
      return info;
    },
    // Ein Bild meldet nicht, dass die Datei fehlt: Wer eines lädt, lässt nachsehen, damit „Erneut versuchen“ sie findet
    imageUrl: (seite, breite) => {
      nachsehen();
      return uebernahmeseiteUrl(kennung, seite, breite);
    },
    imageWidths: BILDBREITEN,
    text: async (seite): Promise<PageText> => {
      const text = await geduldig(() => mitDatei(() => getUebernahmeSeitentext({ data: { datei: kennung, seite } })), ende);
      return text ?? { ...(groessen[seite - 1] ?? { width: 595, height: 842 }), lines: [], truncated: false };
    },
    ...(mitSuche
      ? {
          search: async (text: string) =>
            text.trim() === ""
              ? KEINE_TREFFER
              : ((await geduldig(() => mitDatei(() => sucheInUebernahmeDatei({ data: { datei: kennung, text: text.slice(0, SUCHE_HOECHSTENS) } })), ende)) ??
                KEINE_TREFFER),
        }
      : {}),
  };
}
