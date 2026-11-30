type CsvImportResult = {
  assigned?: number;
  created: number;
  duplicates: number;
  failed: number;
  unconfirmed?: number;
  updated?: number;
};

/** Abschlussmeldung des CSV-Imports, getrennt von der Seite für eine kompakte Importansicht. */
export function csvImportNotice(result: CsvImportResult, meta: { singular: string; plural: string }): string {
  const assigned = result.assigned ? `, ${result.assigned} ${result.assigned === 1 ? "Personenkonto" : "Personenkonten"} zugeordnet` : "";
  const updated = result.updated ? `, ${result.updated} Artikel aktualisiert` : "";
  const skipped = [
    result.unconfirmed && `${result.unconfirmed} nicht ${result.unconfirmed === 1 ? "bestätigter Vorschlag" : "bestätigte Vorschläge"}`,
    result.duplicates > 0 && `${result.duplicates} ${result.duplicates === 1 ? "Dublette" : "Dubletten"}`,
    result.failed > 0 && `${result.failed} fehlerhafte ${result.failed === 1 ? "Zeile" : "Zeilen"}`,
  ]
    .filter(Boolean)
    .join(" und ");
  return `${result.created} ${result.created === 1 ? meta.singular : meta.plural} übernommen${updated}${assigned}${skipped ? `, ${skipped} übersprungen` : ""}.`;
}
