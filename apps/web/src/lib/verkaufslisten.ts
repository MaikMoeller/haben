import type { DeliveryStatus } from "@haben/core";
import { z } from "zod/mini";
import type { QuoteListStatus } from "../server/modules/rechnungen/index.ts";
import { imZeitraum, type ListenZeitraum, zeitraumFelder, zeitraumGesetzt } from "./listen-zeitraum.ts";
import { textInAdresse } from "./text-in-adresse.ts";

/*
 * Filter über den Listen der Angebote, Auftragsbestätigungen und Lieferscheine: Suche, Zeitraum und Stand in der Adresse,
 * die Gruppen der Stände und ihre Namen auf den Chips. Rechnungen haben ihre eigenen in rechnungsliste.ts.
 */

export const ANGEBOTSFILTER = ["entwurf", "offen", "angenommen", "erledigt"] as const;
export const BESTAETIGUNGSFILTER = ["offen", "geliefert", "berechnen"] as const;
export const LIEFERSCHEINFILTER = ["entwurf", "festgeschrieben", "storniert"] as const;

export type Angebotsfilter = (typeof ANGEBOTSFILTER)[number];
export type Bestaetigungsfilter = (typeof BESTAETIGUNGSFILTER)[number];
export type Lieferscheinfilter = (typeof LIEFERSCHEINFILTER)[number];

export const ANGEBOTSFILTER_NAME: Record<Angebotsfilter, string> = {
  entwurf: "Entwürfe",
  offen: "Offen",
  angenommen: "Angenommen",
  erledigt: "Erledigt",
};
export const BESTAETIGUNGSFILTER_NAME: Record<Bestaetigungsfilter, string> = {
  offen: "Zu liefern",
  geliefert: "Geliefert",
  berechnen: "Zu berechnen",
};
export const LIEFERSCHEINFILTER_NAME: Record<Lieferscheinfilter, string> = {
  entwurf: "Entwürfe",
  festgeschrieben: "Festgeschrieben",
  storniert: "Storniert",
};

/** Suche und Zeitraum in der Adresse jeder der drei Listen; `status` kommt je Liste dazu */
export const verkaufslisteAdresse = {
  suche: z.optional(textInAdresse(z.string())),
  ...zeitraumFelder,
};

/** Abgelaufene Angebote bleiben offen: Der Kunde hat nicht geantwortet, nachfassen lohnt sich */
const ANGEBOT_GRUPPE: Record<QuoteListStatus, Angebotsfilter> = {
  entwurf: "entwurf",
  offen: "offen",
  abgelaufen: "offen",
  angenommen: "angenommen",
  abgerechnet: "erledigt",
  abgelehnt: "erledigt",
  ersetzt: "erledigt",
};

/** Status importierter Angebote, wie ihn die Quelle nennt (ORDER_STATUSES in auftraege.ts); teilweise berechnete sind noch abzurechnen */
const IMPORT_GRUPPE: Record<string, Angebotsfilter> = {
  "100": "entwurf",
  draft: "entwurf",
  Entwurf: "entwurf",
  "200": "offen",
  open: "offen",
  created: "offen",
  sent: "offen",
  negotiation: "offen",
  Verschickt: "offen",
  "500": "angenommen",
  "750": "angenommen",
  accepted: "angenommen",
  partlyInvoiced: "angenommen",
  partially_billed: "angenommen",
  Angenommen: "angenommen",
  "300": "erledigt",
  "1000": "erledigt",
  declined: "erledigt",
  rejected: "erledigt",
  invoiced: "erledigt",
  billed: "erledigt",
  archived: "erledigt",
  Storniert: "erledigt",
  Abgelehnt: "erledigt",
};

type Angebot = { issueDate: string | null } & ({ imported: false; listStatus: QuoteListStatus } | { imported: true; status: string });

/** Gruppe eines Angebots; ein importiertes mit unbekanntem Status hat keine und steht nur unter „Alle“ */
export const angebotGruppe = (angebot: Angebot): Angebotsfilter | undefined =>
  angebot.imported ? IMPORT_GRUPPE[angebot.status] : ANGEBOT_GRUPPE[angebot.listStatus];

/** Angebote nach Angebotsdatum und Stand; ohne Datum (nur importierte) passt eines in keinen gewählten Zeitraum */
export function filterAngebote<T extends Angebot>(angebote: T[], { status, von, bis }: ListenZeitraum & { status?: Angebotsfilter | undefined }): T[] {
  const imGewaehlten = (tag: string | null) => (tag === null ? !zeitraumGesetzt({ von, bis }) : imZeitraum(tag, { von, bis }));
  return angebote.filter((a) => imGewaehlten(a.issueDate) && (!status || angebotGruppe(a) === status));
}

/** „Zu liefern“ ist alles, woran noch etwas offen ist, auch nach einer Teillieferung */
export const bestaetigungPasst = (stand: DeliveryStatus, filter: Exclude<Bestaetigungsfilter, "berechnen">) =>
  (stand === "complete") === (filter === "geliefert");

/** Chips über den Auftragsbestätigungen: Ausgeblendete Bereiche (Einstellungen › Bereiche) nehmen ihre mit, der gewählte bleibt */
export function bestaetigungsChips(aktiv: { lieferscheine: boolean; schreiben: boolean }, gewaehlt?: Bestaetigungsfilter) {
  const sichtbar = BESTAETIGUNGSFILTER.filter((stand) => stand === gewaehlt || (stand === "berechnen" ? aktiv.schreiben : aktiv.lieferscheine));
  return Object.fromEntries(sichtbar.map((stand) => [stand, BESTAETIGUNGSFILTER_NAME[stand]]));
}
