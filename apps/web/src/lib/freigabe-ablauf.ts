import { inPaketen } from "../components/in-paketen.ts";
import { errorMessage } from "./format.ts";
import { abschlussText, type Entwurf, ergebnisText, type Freigabe, FREIGEBEN_JE_AUFRUF, type LaufDaten } from "./freigabe.ts";

/* Ablauf der gemeinsamen Freigabe (#2638) ohne React: was in welchen Paketen an den Server geht und was danach dasteht */

type Lauf = Pick<LaufDaten, "quelle" | "datum">;

/** `weiter` fragt nach jedem Paket, ob es weitergeht; `fortschritt` bekommt, wie viele Einträge fertig sind */
export type Steuerung = { weiter: () => boolean; fortschritt: (fertig: number) => void };

/** Was nach einem Ablauf im Hinweis steht */
export type Ende = { meldung: string; gelungen: boolean };

/** Schickt alle Einträge in Paketen; bei einem Fehler oder Anhalten kommt zurück, was bis dahin fertig ist */
export async function arbeiteInPaketen<E, T>(eintraege: readonly E[], aufruf: (teil: E[]) => Promise<T[]>, groesse: number, steuerung: Steuerung) {
  const fertig: T[] = [];
  try {
    await inPaketen(eintraege, aufruf, groesse, (teil) => {
      fertig.push(...teil);
      steuerung.fortschritt(fertig.length);
      return steuerung.weiter();
    });
    return { fertig, fehler: null, vollstaendig: fertig.length === eintraege.length };
  } catch (error) {
    return { fertig, fehler: errorMessage(error), vollstaendig: false };
  }
}

const mailGescheitert = (e: Freigabe) => e.versand?.status === "fehlgeschlagen";

/** Gründe je Rechnung, ohne Einträge ohne Grund */
const gruende = (ergebnis: readonly Freigabe[], grund: (e: Freigabe) => string | null | undefined): ReadonlyMap<string, string> =>
  new Map(
    ergebnis.flatMap((e) => {
      const text = grund(e);
      return text ? [[e.id, text] as const] : [];
    }),
  );

const versandFehler = (e: Freigabe) => (e.versand?.status === "fehlgeschlagen" ? e.versand.fehler : null);

/** Schreibt die Auswahl mit dem geprüften Stand fest und sendet sie auf Wunsch */
export async function freigeben({
  lauf: { quelle, datum },
  auswahl,
  senden,
  aufruf,
  steuerung,
}: {
  lauf: Lauf;
  auswahl: readonly (Pick<Entwurf, "id" | "kunde" | "kennung"> & { version: string })[];
  senden: boolean;
  aufruf: (paket: Lauf & { senden: boolean; entwuerfe: { id: string; version: string }[] }) => Promise<Freigabe[]>;
  steuerung: Steuerung;
}) {
  const namen = new Map(auswahl.map((e) => [e.id, e]));
  const { fertig, ...ende } = await arbeiteInPaketen(
    auswahl.map(({ id, version }) => ({ id, version })),
    (entwuerfe) => aufruf({ quelle, datum, senden, entwuerfe }),
    FREIGEBEN_JE_AUFRUF,
    steuerung,
  );
  return {
    ergebnis: fertig.map((e) => ({ ...e, kunde: namen.get(e.id)?.kunde ?? "", kennung: namen.get(e.id)?.kennung ?? "" })),
    mailFehler: gruende(fertig, versandFehler),
    meldung: abschlussText(ergebnisText(fertig), ende),
    gelungen: !ende.fehler && fertig.every((e) => e.fehler === null && !mailGescheitert(e)),
  };
}

/** Sendet E-Mails nach; hier ist auch eine abgelehnte Rechnung ein Grund, der an ihrer Zeile steht */
export async function nachsenden({
  lauf: { quelle, datum },
  ids,
  aufruf,
  steuerung,
}: {
  lauf: Lauf;
  ids: readonly string[];
  aufruf: (paket: Lauf & { ids: string[] }) => Promise<Freigabe[]>;
  steuerung: Steuerung;
}) {
  const { fertig, ...ende } = await arbeiteInPaketen(ids, (teil) => aufruf({ quelle, datum, ids: teil }), FREIGEBEN_JE_AUFRUF, steuerung);
  const gesendet = fertig.filter((e) => e.versand && !mailGescheitert(e)).length;
  return {
    mailFehler: gruende(fertig, (e) => e.fehler ?? versandFehler(e)),
    meldung: abschlussText(`${gesendet} von ${ids.length} per E-Mail gesendet.`, ende),
    gelungen: !ende.fehler && gesendet === fertig.length,
  };
}

/**
 * Lädt die Listen neu und sagt, ob es ging. `probe` ruft vorher den Server: Scheitert erst das Laden der Seite,
 * ersetzt die Fehlerseite die Meldung, was schon festgeschrieben ist.
 */
export async function neuLaden(meldung: string, probe: () => Promise<unknown>, laden: () => Promise<void>) {
  const erreichbar = await probe().then(
    () => true,
    () => false,
  );
  if (!erreichbar) {
    return { geladen: false, meldung: `${meldung} Die Angaben unten ließen sich nicht neu laden. Lade die Seite neu, sobald die Verbindung wieder steht.` };
  }
  await laden();
  return { geladen: true, meldung };
}

type MitId = { id: string };

/**
 * Was nach „Alle auswählen“ abgewählt ist. Das Abwählen gilt für alle Entwürfe des Laufs: Ein Entwurf, den nur der Versand
 * ausschließt, wäre sonst nach dem Ausschalten des Versands ungefragt gewählt.
 */
export const alleUmschalten = (stand: { entwuerfe: readonly MitId[]; waehlbar: readonly MitId[]; auswahl: readonly MitId[] }): ReadonlySet<string> =>
  new Set(stand.auswahl.length === stand.waehlbar.length ? stand.entwuerfe.map((e) => e.id) : []);
