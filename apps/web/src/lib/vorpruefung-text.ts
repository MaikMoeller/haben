import { periodLabel } from "@haben/core";
import type { MonatsVorpruefung } from "../server/modules/auswertungen/index.ts";
import { formatDate } from "./format.ts";

/* Sätze der Monatsansicht „Auswertungen › Vorprüfung“ (#4061): was erledigt ist, was fehlt und wann ein Monat vollständig heißt */

type Hinweis = MonatsVorpruefung["hinweise"][number];
type Voranmeldung = NonNullable<MonatsVorpruefung["voranmeldung"]>;

const BEREICHE: { name: string; links: Hinweis["link"][] }[] = [
  { name: "Bankumsätze bis zum Monatsende da und zugeordnet", links: ["/bank"] },
  { name: "Belege gebucht", links: ["/belege", "/dauerbelege"] },
  { name: "Rechnungen festgeschrieben", links: ["/rechnungen", "/rechnungen/wiederkehrend"] },
  { name: "Keine Unstimmigkeit in den Buchungen gefunden", links: ["/konten", "/buchungen"] },
];

/** Wozu Haben nichts gemeldet hat; die Bank nur mit Umsätzen bis zum Ende des Zeitraums */
export function erledigtes({ hinweise, voranmeldung, bankAktuell, stand }: MonatsVorpruefung): string[] {
  const bereiche = BEREICHE.filter(({ links }) => !hinweise.some((h) => links.includes(h.link)) && (bankAktuell || !links.includes("/bank")));
  const namen = bereiche.map(({ name, links }) => (stand === "laeuft" && links.includes("/bank") ? "Bankumsätze bis gestern da und zugeordnet" : name));
  return voranmeldung?.stand === "abgegeben" && voranmeldung.geaendert.length === 0 ? [...namen, `Voranmeldung ${voranmeldung.bezeichnung} abgegeben`] : namen;
}

/** „Vollständig“ nur, wenn auch die Umsätze der Bank bis zum Monatsende da sind; sonst fehlt Haben die Grundlage dafür */
export function ohneOffenes({ monat, stand, bankAktuell }: MonatsVorpruefung): string {
  const name = periodLabel(monat);
  if (stand === "laeuft") return `${name} läuft noch, bisher ist nichts offen.`;
  return bankAktuell ? `${name} ist vollständig.` : `Für ${name} ist nichts offen. Bankumsätze bis zum Monatsende gibt es in Haben nicht.`;
}

/** Fehlt sie, ist sie überfällig oder passt sie nicht mehr zu den Buchungen? Vor dem Ende ihres Zeitraums ist nichts zu tun */
export const voranmeldungOffen = ({ stand, geaendert }: Voranmeldung) => stand === "offen" || stand === "ueberfaellig" || geaendert.length > 0;

export function voranmeldungText({ bezeichnung, faellig, stand, geaendert }: Voranmeldung): string {
  if (geaendert.length > 0)
    return `Voranmeldung ${bezeichnung} passt nicht mehr zu den Buchungen (${geaendert.join(", ")}). Prüfe, ob du sie berichtigen musst.`;
  if (stand === "ueberfaellig") return `Voranmeldung ${bezeichnung} ist überfällig seit ${formatDate(faellig)}.`;
  return `Voranmeldung ${bezeichnung} ist noch nicht abgegeben, fällig am ${formatDate(faellig)}.`;
}
