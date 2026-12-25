/** So viele Lieferscheine nimmt eine Rechnung auf (#3546): Ihre Nummern passen in den Fußtext, die Auswahl bleibt überschaubar */
export const LIEFERSCHEINE_JE_RECHNUNG = 50;

/** Warum aus der Auswahl kein Entwurf wird, sonst null */
export function auswahlFehler(anzahl: number): string | null {
  if (anzahl === 0) return "Wähle mindestens einen Lieferschein.";
  return anzahl > LIEFERSCHEINE_JE_RECHNUNG ? `Eine Rechnung nimmt höchstens ${LIEFERSCHEINE_JE_RECHNUNG} Lieferscheine auf; gewählt sind ${anzahl}.` : null;
}

/** Kunden mit offenen Lieferscheinen für die Auswahl, in der Reihenfolge der Liste, mit deren Anzahl */
export function abrechenbareKunden(notes: readonly { contactId: string; customer: string }[]) {
  const anzahl = new Map<string, { name: string; n: number }>();
  for (const { contactId, customer } of notes) anzahl.set(contactId, { name: customer, n: (anzahl.get(contactId)?.n ?? 0) + 1 });
  return [...anzahl].map(([value, { name, n }]) => ({ value, label: name, description: n === 1 ? "1 offener Lieferschein" : `${n} offene Lieferscheine` }));
}
