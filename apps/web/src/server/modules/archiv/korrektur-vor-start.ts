import { kalenderjahr } from "@haben/core";
import { readEInvoice } from "@haben/dokumente";
import { withActor } from "../../db/actor.ts";
import { storeFile } from "../../storage.ts";
import { formatDate } from "../../../lib/format.ts";
import { startInHaben } from "../auswertungen/index.ts";
import { discardOutgoing } from "../belege/index.ts";
import { voranmeldungDesTags } from "../umsatzsteuer/index.ts";
import { db, type Db, type Tx } from "../../db/index.ts";
import {
  behandlungDerKorrektur,
  InvoiceError,
  korrekturVorStartKonflikt,
  korrekturVorStartProblem,
  looksLikePdf,
  rechnungDerKorrektur,
  versteuerungDerRechnung,
} from "../rechnungen/index.ts";
import { archiveFetchedFile } from "./archive.ts";

/*
 * Storno oder Korrektur aus dem Fremdsystem zu einer Rechnung vor dem Start in Haben, die im alten Programm nicht bezahlt
 * war (#2911): Sie hebt nur die Forderung in den alten Büchern auf und wirkt dort, Haben bucht sie nicht. Das Original
 * gehört trotzdem aufbewahrt (§ 147 AO); Haben legt es unter „Sonstiges“ im Archiv ab, im Jahr der Korrektur. Kommt die
 * Datei aus „Zu übernehmen“, ist der Eintrag danach verworfen, damit sie nicht wieder angeboten wird. Bei Soll (im Jahr der
 * Leistung) mindert die Korrektur die Steuer im Monat ihres Datums; das trägt man von Hand in die Voranmeldung ein, die Notiz erinnert daran.
 */

export async function archiveKorrekturVorStart(
  actor: string,
  input: { number: string; issueDate: string },
  file: { bytes: Uint8Array; filename: string; mimeType: string },
  postfach: string | null,
): Promise<{ archiveFileId: string }> {
  const read = looksLikePdf(file.bytes) ? await readEInvoice(file).catch(() => null) : null;
  if (!read) throw new InvoiceError("Ein Storno oder eine Korrektur zu einer Rechnung vor dem Start legt Haben nur aus einer E-Rechnung (ZUGFeRD) im PDF ab.");
  const xml = read.invoice;
  // Vor dem Speichern prüfen, damit eine abgelehnte Datei nicht im Speicher liegen bleibt; in der Transaktion noch einmal
  const pruefen = async (q: Db | Tx) => {
    const problem = korrekturVorStartProblem(xml, await startInHaben(q), input);
    if (problem) throw new InvoiceError(problem);
    const rechnung = rechnungDerKorrektur(xml)!;
    const konflikt = await korrekturVorStartKonflikt(q, input.number, rechnung.number);
    if (konflikt) throw new InvoiceError(konflikt);
    return rechnung;
  };
  await pruefen(db);
  const sha256 = await storeFile(file.bytes);
  return withActor(actor, async (tx) => {
    // Erst der Eintrag (er hält die Kette im Audit-Log), dann die Prüfung: Ein zweites Fenster kann inzwischen gebucht haben
    if (postfach && !(await discardOutgoing(actor, postfach, tx))) throw new InvoiceError("Diese Ausgangsrechnung wartet nicht mehr auf das Übernehmen.");
    const rechnung = await pruefen(tx);
    // Nur bei Soll im Jahr der Leistung und nur mit ausgewiesener Steuer: eine Rechnung nach § 19 hat keine Umsatzsteuer zu mindern
    const steuer = behandlungDerKorrektur(xml) === "regulaer" && xml.taxes.some((t) => t.tax !== 0);
    const soll = steuer && (await versteuerungDerRechnung(xml, tx)) === "soll";
    const voranmeldung = soll ? await voranmeldungDesTags(input.issueDate, tx) : null;
    const minderung = !soll
      ? ""
      : voranmeldung
        ? ` Die Minderung der Umsatzsteuer gehört in die Voranmeldung ${voranmeldung} (Werte von Hand ändern) und in die Umsatzsteuererklärung ${kalenderjahr(input.issueDate)}.`
        : ` Die Minderung der Umsatzsteuer gehört in die Umsatzsteuererklärung ${kalenderjahr(input.issueDate)}.`;
    const archiveFileId = await archiveFetchedFile(tx, {
      bytes: file.bytes,
      sha256,
      filename: file.filename,
      kind: "sonstiges",
      year: kalenderjahr(input.issueDate),
      note: `${input.number} vom ${formatDate(input.issueDate)}: Storno oder Korrektur der Rechnung ${rechnung.number} vom ${formatDate(rechnung.issueDate)} aus den alten Büchern, dort nicht bezahlt; in Haben nicht gebucht.${minderung}`,
    });
    return { archiveFileId };
  });
}
