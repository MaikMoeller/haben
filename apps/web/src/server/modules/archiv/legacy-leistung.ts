/**
 * Leistungszeitraum eines Belegs aus dem Quellprogramm, soweit die Quelle ihn belegt. Frühere WISO-Importe setzten das
 * Zahlungsdatum als Leistung, obwohl die Buchungsdatei keine nennt (#565); gelesen wird die unveränderliche Archivzeile
 * deshalb ohne. Quelle: https://github.com/Speicherstadt/haben/issues/565
 */
export function belegterLeistungszeitraum(voucher: { source: string; serviceFrom: string | null; serviceTo: string | null }) {
  if (voucher.source === "wiso") return { serviceFrom: null, serviceTo: null };
  return { serviceFrom: voucher.serviceFrom, serviceTo: voucher.serviceTo };
}
