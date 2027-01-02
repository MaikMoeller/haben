/** Text für einen regulären Ausdruck */
export const maskiert = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, (zeichen) => `\\${zeichen}`);

/**
 * Ein Eintrag samt der Kontonummer, die Auswahllisten dahinter nennen: „Fahrzeug (0320)“ (#4566). Die Nummer darf fehlen, etwa
 * bei „Regulär“; dass sie stimmt, prüfen die Tests zu lib/konto-nummer.ts und die Abläufe, die sie ausschreiben.
 * Jeder Leerraum gilt gleich: Playwright liest geschützte Leerzeichen („20.000,00 €“) als einfache, der Text im DOM behält sie.
 */
export const mitKonto = (text: string): RegExp => new RegExp(`^${maskiert(text.trim()).replace(/\s+/g, "\\s+")}(?: \\([0-9]{4}\\))?$`);
