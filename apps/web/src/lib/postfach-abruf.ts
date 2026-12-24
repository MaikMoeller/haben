/** Texte zum Postfach für Belege, ohne Serverfunktionen, damit Tests sie laden können */

/** Was „Jetzt abrufen“ meldet; Mails nicht freigegebener Absender und Mails ohne möglichen Beleg bleiben ungelesen und zählen nur als Hinweis */
export function abrufText(r: {
  messages: number;
  documents: number;
  duplicates: number;
  skipped: number;
  rejected: number;
  withoutReceipt?: number;
  outgoing?: number;
}): string {
  const mails = (n: number) => `${n} ${n === 1 ? "Mail" : "Mails"}`;
  const ungelesen = [
    r.rejected ? ` ${mails(r.rejected)} nicht freigegebener Absender ungelesen gelassen.` : "",
    r.withoutReceipt ? ` ${mails(r.withoutReceipt)} ohne möglichen Beleg ungelesen gelassen.` : "",
  ].join("");
  if (r.messages === 0) return `Keine neuen Mails.${ungelesen}`;
  const teile = [
    `${r.documents} neue Belege`,
    r.outgoing ? `${r.outgoing} Ausgangsrechnungen zum Übernehmen` : "",
    r.duplicates ? `${r.duplicates} schon vorhanden` : "",
    r.skipped ? `${r.skipped} übersprungen` : "",
  ];
  return `${mails(r.messages)} abgerufen: ${teile.filter(Boolean).join(", ")}.${ungelesen}`;
}
