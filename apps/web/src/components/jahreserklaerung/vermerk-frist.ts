/** Was der Vermerk einer Abgabe für die Frist heißt: Mit Betrieben ist sie erst erledigt, wenn alle abgegeben sind (euerAbgegebeneJahre) */
export const fristHinweis = (weitereOffen = 0) =>
  weitereOffen > 0
    ? "Die Frist ist erledigt, sobald alle Betriebe abgegeben sind. Der Vorgang erscheint im Verlauf."
    : "Die Frist ist damit erledigt, und der Vorgang erscheint im Verlauf.";
