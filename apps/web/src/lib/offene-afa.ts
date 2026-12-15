/** Was das Buchen des Jahres unter Anlagen noch bucht, als Text: „eine Anlage“, „2 Anlagen und ein Fahrzeug“, „ein Fahrzeug“ (#3085) */
export function offeneAfaText({ anlagen, fahrzeuge }: { anlagen: number; fahrzeuge: number }): string {
  return [anlagen > 0 && (anlagen === 1 ? "eine Anlage" : `${anlagen} Anlagen`), fahrzeuge > 0 && (fahrzeuge === 1 ? "ein Fahrzeug" : `${fahrzeuge} Fahrzeuge`)]
    .filter(Boolean)
    .join(" und ");
}
