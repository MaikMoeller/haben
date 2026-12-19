import { SevdeskApiError } from "@haben/import";
import type { SevdeskExportProgress } from "../../db/schema.ts";
import { analyseSevdeskExport, SevdeskExportError } from "./sevdesk-export.ts";
import { sevdeskClient } from "./sevdesk-zugang.ts";

/*
 * DATEV-Export aus sevDesk über die API (#472), als Option neben dem Hochladen von Hand. Der Auftrag ist der einzige
 * Schreibaufruf an sevDesk (POST, nie festschreiben, siehe client.ts); Fortschritt und Download sind GET. Die ZIP-Datei
 * geht danach denselben Weg wie ein Upload: prüfen (analyseSevdeskExport), dann auf Knopfdruck übernehmen. Ohne
 * Belegbilder: Der Lauf legt deshalb keine Belege an, nur ZIP-Datei und Buchungsstapel; die Belege holt Schritt 2.
 */

/** Wie oft und in welchem Abstand Haben den Fortschritt abfragt, bevor es aufgibt (etwa fünf Minuten) */
const VERSUCHE = 150;
const PAUSE_MS = 2000;

/**
 * Angenommene Aufträge je Geschäftsjahr: Scheitert danach Fortschritt oder Download, setzt ein neuer Versuch denselben
 * Auftrag fort, statt in sevDesk einen zweiten anzulegen. Nur im Prozess; nach einem Tag gilt ein Auftrag als verbraucht.
 */
const auftraege = new Map<number, { jobId: string; seit: number }>();
const AUFTRAG_GILT_MS = 24 * 60 * 60 * 1000;

const HAND = "Lade den Export stattdessen von Hand hoch (Steuern › Mein Steuerberater in sevDesk).";

export interface DatevApiOptionen {
  sleep?: (ms: number) => Promise<void>;
}

/** Holt den DATEV-Export eines Geschäftsjahres aus sevDesk und prüft ihn wie einen Upload; legt noch nichts an. */
export async function holeSevdeskDatevExport(year: number, optionen: DatevApiOptionen = {}): Promise<SevdeskExportProgress> {
  const sleep = optionen.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const client = await sevdeskClient();
  const offen = auftraege.get(year);
  let jobId: string;
  try {
    // Kein Buchungsjahr: Zeitraum des Exportauftrags beim externen Dienst (sevdesk)
    jobId = offen && Date.now() - offen.seit < AUFTRAG_GILT_MS ? offen.jobId : await client.createDatevExportJob(`${year}-01-01`, `${year}-12-31`);
    auftraege.set(year, { jobId, seit: offen?.jobId === jobId ? offen.seit : Date.now() });
  } catch (error) {
    if (error instanceof SevdeskApiError && (error.status === 401 || error.status === 403)) throw new SevdeskExportError(error.message);
    // Etwa ohne Beginn des Wirtschaftsjahres in sevDesk (accountingYearBegin); den setzt Haben bewusst nicht
    throw new SevdeskExportError(`sevDesk hat den Exportauftrag abgelehnt: ${grund(error)} ${HAND}`);
  }
  try {
    const hash = await client.datevExportProgressHash(jobId);
    let fertig = false;
    for (let i = 0; i < VERSUCHE && !fertig; i++) {
      const stand = await client.datevExportProgress(hash);
      if (stand?.failure) {
        auftraege.delete(year);
        throw new SevdeskExportError(`sevDesk meldet einen Fehler beim Export. ${HAND}`);
      }
      fertig = (stand?.percent ?? 0) >= 100;
      if (!fertig) await sleep(PAUSE_MS);
    }
    if (!fertig) throw new SevdeskExportError(`Der Export ist nach fünf Minuten nicht fertig. Versuche es später noch einmal oder: ${HAND}`);
    const info = await client.datevExportDownloadInfo(jobId);
    const bytes = await client.datevExportDownload(info.link);
    const analyse = await analyseSevdeskExport(bytes, info.filename ?? `sevdesk-datev-${year}.zip`, { nurStapel: true });
    auftraege.delete(year);
    return analyse;
  } catch (error) {
    if (error instanceof SevdeskExportError) throw error;
    throw new SevdeskExportError(`Der Export ließ sich nicht abholen: ${grund(error)} ${HAND}`);
  }
}

function grund(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.endsWith(".") ? text : `${text}.`;
}
