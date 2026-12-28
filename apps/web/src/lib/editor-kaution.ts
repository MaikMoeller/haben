// Kaution als Position im Editor (#1664)

/** Satz, Rabatt, Arbeitskosten und eigenes Erlöskonto zählen an einer Kaution nicht; die Zeile behält sie für den Weg zurück zur Leistung */
export const wirksam = <T extends { kaution?: boolean; ownAccountId?: string | null | undefined }>(line: T): T =>
  line.kaution
    ? { ...line, taxRate: 0, discount: "", arbeitskosten: false, arbeitsanteil: null, ...(line.ownAccountId !== undefined ? { ownAccountId: null } : {}) }
    : line;
