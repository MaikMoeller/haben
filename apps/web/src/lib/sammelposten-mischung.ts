/*
 * Sammelposten und andere Abschreibung im selben Wirtschaftsjahr (#3923): Der Sammelposten gilt für alle in einem
 * Wirtschaftsjahr angeschafften, allein nutzbaren Wirtschaftsgüter über 250 € bis 1.000 € netto einheitlich (§ 6 Abs. 2a
 * Satz 5 EStG; BMF vom 30.09.2010, Rn. 6 und 7). Haben weist nur darauf hin: Ob etwas allein nutzbar ist, weiß es nicht.
 */

/** Betrieb der Anschaffung; null ohne eingeschaltete Betriebe */
type AnschaffungBetrieb = { id: string; name: string } | null;

/** Eine Anschaffung des Wirtschaftsjahres über 250 € bis 1.000 € netto, im Sammelposten oder anders abgesetzt */
export interface Anschaffung {
  name: string;
  sammelposten: boolean;
  betrieb: AnschaffungBetrieb;
}

/** Namen der Anschaffungen eines Betriebs im Sammelposten und daneben */
export interface SammelpostenMischung {
  betrieb: AnschaffungBetrieb;
  sammelposten: string[];
  anders: string[];
}

const namen = (anschaffungen: readonly Anschaffung[]) => [...new Set(anschaffungen.map((a) => a.name))];

/** Je Betrieb mit beidem ein Eintrag: Der Sammelposten wird je Bilanz bzw. EÜR gebildet (BMF vom 30.09.2010, Rn. 9) */
export function sammelpostenMischungen(anschaffungen: readonly Anschaffung[]): SammelpostenMischung[] {
  const betriebe = new Map(anschaffungen.map((a) => [a.betrieb?.id, a.betrieb]));
  return [...betriebe]
    .map(([id, betrieb]) => ({ betrieb, eigene: anschaffungen.filter((a) => a.betrieb?.id === id) }))
    .map(({ betrieb, eigene }) => ({
      betrieb,
      sammelposten: namen(eigene.filter((a) => a.sammelposten)),
      anders: namen(eigene.filter((a) => !a.sammelposten)),
    }))
    .filter((m) => m.sammelposten.length > 0 && m.anders.length > 0);
}

const aufzaehlung = (liste: readonly string[]) => liste.map((name) => `„${name}“`).join(", ");

/** Bis sechs Namen alle, sonst fünf und die Zahl der übrigen */
const gekuerzteAufzaehlung = (liste: readonly string[]) =>
  liste.length > 6 ? `${aufzaehlung(liste.slice(0, 5))} und ${liste.length - 5} weitere` : aufzaehlung(liste);

/** Text des Hinweises; `gekuerzt` für die Jahreserklärung, die auf die Anlagen mit allen Namen verweist */
export function sammelpostenMischungText({ betrieb, sammelposten, anders }: SammelpostenMischung, { gekuerzt = false } = {}): string {
  const liste = gekuerzt ? gekuerzteAufzaehlung : aufzaehlung;
  return (
    `${betrieb ? `Betrieb „${betrieb.name}“: ` : ""}Die Abschreibungen des Jahres passen vielleicht nicht zusammen: ` +
    `Im Sammelposten (über fünf Jahre verteilt): ${liste(sammelposten)}. Anders abgesetzt: ${liste(anders)}. ` +
    "Ein Sammelposten gilt für alles aus dem Wirtschaftsjahr, was über 250\u00a0€ bis 1.000\u00a0€ netto kostet und allein nutzbar ist " +
    "(§\u00a06 Abs.\u00a02a Satz\u00a05 EStG). Im Zweifel mit der Steuerberatung abstimmen."
  );
}
