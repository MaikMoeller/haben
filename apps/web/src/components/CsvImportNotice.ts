type CsvImportResult = {
  assigned?: number;
  created: number;
  duplicates: number;
  failed: number;
  skipped?: number;
  unconfirmed?: number;
  updated?: number;
};

/** Abschlussmeldung des CSV-Imports, getrennt von der Seite für eine kompakte Importansicht. */
export function csvImportNotice(result: CsvImportResult, meta: { singular: string; plural: string }): string {
  const assigned = result.assigned ? `, ${result.assigned} ${result.assigned === 1 ? "Personenkonto" : "Personenkonten"} zugeordnet` : "";
  const updated = result.updated ? `, ${result.updated} Artikel aktualisiert` : "";
  const left = [
    result.unconfirmed && `${result.unconfirmed} nicht ${result.unconfirmed === 1 ? "bestätigter Vorschlag" : "bestätigte Vorschläge"}`,
    result.duplicates > 0 && `${result.duplicates} ${result.duplicates === 1 ? "Dublette" : "Dubletten"}`,
    result.skipped && `${result.skipped} ${result.skipped === 1 ? "Zeile" : "Zeilen"} ohne Eintrag`,
    result.failed > 0 && `${result.failed} fehlerhafte ${result.failed === 1 ? "Zeile" : "Zeilen"}`,
  ].filter((part): part is string => Boolean(part));
  return `${result.created} ${result.created === 1 ? meta.singular : meta.plural} übernommen${updated}${assigned}${left.length > 0 ? `, ${new Intl.ListFormat("de").format(left)} übersprungen` : ""}.`;
}
