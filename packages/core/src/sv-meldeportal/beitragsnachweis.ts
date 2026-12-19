import { monatsgrenzen } from "../lohnabrechnung/index.ts";
import type { Cents } from "../money.ts";
import type { SvAnteile } from "../sozialversicherung/index.ts";
import { type Beitragstermine, beitragstermine } from "./termine.ts";
import { type Abschnitt, betragText, datumText, type Einzugsstelle, type Feld, monatsschluessel, type SvAbrechnung, type SvPerson } from "./typen.ts";

/*
 * Minijob-Zentrale, Beitragsnachweis für geringfügig Beschäftigte (§ 28f Abs. 3 SGB IV):
 * KV pauschal (6000), RV voll (0100) oder pauschal (0500), Umlagen und ggf. Steuernummer und Pauschsteuer.
 * https://info.sv-meldeportal.de/wp-content/uploads/de-benutzerhandbuch.pdf, Kap. 4.2
 */

/** Betriebsnummer der Minijob-Zentrale (Deutsche Rentenversicherung Knappschaft-Bahn-See) */
export const MINIJOB_ZENTRALE: Einzugsstelle = { art: "minijob-zentrale", name: "Minijob-Zentrale", betriebsnummer: "98000006" };

/** Nur Minijobs gehen in die Ausfüllliste ein. */
export function einzugsstelle(p: SvPerson): Einzugsstelle | null {
  return p.lohn.art === "minijob" ? MINIJOB_ZENTRALE : null;
}

/** Schlüssel, unter dem Haben den Vermerk „im Portal abgegeben“ zum Beitragsnachweis führt */
export const beitragsnachweisGegenstand = (jahr: number, monat: number, betriebsnummer: string): string =>
  `beitragsnachweis:${monatsschluessel(jahr, monat)}:${betriebsnummer}`;

/** KV pauschal bei gesetzlicher Versicherung, RV voll oder nach Befreiung pauschal, ohne AV und PV. */
export function gerechneteBeitragsgruppen(p: SvPerson): string | null {
  const l = p.lohn;
  if (l.art === "minijob") return `${l.kv.art === "gesetzlich" ? 6 : 0}${l.minijob.rvBefreit ? 5 : 1}00`;
  return null;
}

/** Personengruppe, für die Haben rechnet: 109 geringfügig entlohnt */
export function gerechnetePersonengruppe(p: SvPerson): string | null {
  return p.lohn.art === "minijob" ? "109" : null;
}

/** Hinweise, wenn die Schlüssel in den Stammdaten fehlen oder nicht zu dem passen, womit Haben gerechnet hat */
export function schluesselHinweise(p: SvPerson): string[] {
  const name = `${p.vorname} ${p.nachname}`;
  const hinweise: string[] = [];
  const pruefe = (label: string, wert: string, gerechnet: string | null) => {
    if (!gerechnet) return;
    if (!wert) hinweise.push(`${name}: ${label} fehlt in den Stammdaten; Haben hat mit ${gerechnet} gerechnet.`);
    else if (wert !== gerechnet)
      hinweise.push(`${name}: ${label} in den Stammdaten ist ${wert}, Haben hat aber mit ${gerechnet} gerechnet. Prüfen, bevor du abtippst.`);
  };
  pruefe("Der Beitragsgruppenschlüssel", p.beitragsgruppen, gerechneteBeitragsgruppen(p));
  pruefe("Der Personengruppenschlüssel", p.personengruppe, gerechnetePersonengruppe(p));
  return hinweise;
}

const summe = (z: SvAnteile) => z.an + z.ag;
const summeVon = (abrechnungen: SvAbrechnung[], f: (a: SvAbrechnung) => Cents) => abrechnungen.reduce((s, a) => s + f(a), 0);

function beitragsfeld(schluessel: string | undefined, name: string, betrag: Cents, hinweis?: string): Feld {
  return { name, wert: betragText(betrag), ...(schluessel ? { schluessel } : {}), ...(hinweis ? { hinweis } : {}) };
}

function beitraegeMinijob(a: SvAbrechnung[]): Feld[] {
  const befreit = (x: SvAbrechnung) => x.person.lohn.minijob.rvBefreit;
  return [
    beitragsfeld(
      "6000",
      "Pauschalbeiträge zur Krankenversicherung für geringfügig Beschäftigte",
      summeVon(a, (x) => summe(x.sv.kv)),
    ),
    beitragsfeld(
      "0100",
      "Beiträge zur Rentenversicherung, voller Beitrag",
      summeVon(a, (x) => (befreit(x) ? 0 : summe(x.sv.rv))),
      "ohne Befreiung, mit Anteil des Beschäftigten",
    ),
    beitragsfeld(
      "0500",
      "Pauschalbeiträge zur Rentenversicherung für geringfügig Beschäftigte",
      summeVon(a, (x) => (befreit(x) ? summe(x.sv.rv) : 0)),
      "von der Rentenversicherungspflicht befreit",
    ),
    beitragsfeld(
      undefined,
      "Umlage für Krankheitsaufwendungen (U1)",
      summeVon(a, (x) => x.sv.umlagen.u1),
    ),
    beitragsfeld(
      undefined,
      "Umlage für Mutterschaftsaufwendungen (U2)",
      summeVon(a, (x) => x.sv.umlagen.u2),
    ),
    beitragsfeld(
      "0050",
      "Insolvenzgeldumlage",
      summeVon(a, (x) => x.sv.umlagen.insolvenzgeld),
    ),
    beitragsfeld(
      undefined,
      "Einheitliche Pauschsteuer",
      summeVon(a, (x) => x.sv.pauschsteuer),
      "2 % nach § 40a Abs. 2 EStG",
    ),
  ];
}

export interface Beitragsnachweis {
  gegenstand: string;
  jahr: number;
  monat: number;
  einzugsstelle: Einzugsstelle;
  /** Formular im SV-Meldeportal (Bereich Beitragsnachweis) */
  formular: string;
  abschnitte: Abschnitt[];
  summe: Cents;
  /** Namen der Beschäftigten, deren Abrechnung enthalten ist */
  personen: string[];
  termine: Beitragstermine;
  hinweise: string[];
}

export interface BeitragsnachweisEingabe {
  jahr: number;
  monat: number;
  /** Festgeschriebene, nicht stornierte Abrechnungen des Monats für diese Einzugsstelle */
  abrechnungen: SvAbrechnung[];
  /** Beschäftigte dieser Einzugsstelle, die im Monat noch keine festgeschriebene Abrechnung haben */
  ohneAbrechnung: string[];
  /** Steuernummer des Arbeitgebers, für die Pauschsteuer im Minijob */
  steuernummer: string;
}

/** Beitragsnachweis eines Monats für eine Einzugsstelle, Abschnitt für Abschnitt wie im Formular */
export function beitragsnachweis(e: BeitragsnachweisEingabe): Beitragsnachweis {
  const abrechnungen = e.abrechnungen.filter((a) => a.person.lohn.art === "minijob");
  const beitraege = beitraegeMinijob(abrechnungen);
  const gesamt = summeVon(abrechnungen, (x) => x.sv.arbeitnehmer + x.sv.arbeitgeber);
  const { erster, letzter } = monatsgrenzen(e.jahr, e.monat);
  const pauschsteuer = summeVon(abrechnungen, (x) => x.sv.pauschsteuer) > 0;
  const kopf: Feld[] = [
    {
      name: "Betriebsnummer der Einzugsstelle",
      wert: MINIJOB_ZENTRALE.betriebsnummer,
      hinweis: MINIJOB_ZENTRALE.name,
      ...(MINIJOB_ZENTRALE.betriebsnummer ? {} : { fehlt: true }),
    },
    { name: "Zeitraum von", wert: datumText(erster) },
    { name: "Zeitraum bis", wert: datumText(letzter) },
    { name: "Dauer-Beitragsnachweis", wert: "nein", hinweis: "Haben weist jeden Monat einzeln nach" },
    ...(pauschsteuer
      ? [
          {
            name: "Steuernummer des Arbeitgebers",
            wert: e.steuernummer,
            ...(e.steuernummer ? {} : { fehlt: true }),
            hinweis: "Gehört bei der Pauschsteuer für Minijobs in den Nachweis (§ 28f Abs. 3 Satz 4 SGB IV)",
          },
        ]
      : []),
  ];
  const hinweise = [
    ...(e.ohneAbrechnung.length > 0
      ? [
          `Ohne festgeschriebene Abrechnung nicht enthalten: ${e.ohneAbrechnung.join(", ")}. Der Nachweis nennt die voraussichtliche Beitragsschuld des Monats (§ 23 Abs. 1 SGB IV); erst abrechnen und festschreiben, dann abtippen.`,
        ]
      : []),
    ...[...new Map(abrechnungen.map((a) => [a.person.personalnummer, a.person])).values()].flatMap(schluesselHinweise),
  ];
  return {
    gegenstand: beitragsnachweisGegenstand(e.jahr, e.monat, MINIJOB_ZENTRALE.betriebsnummer),
    jahr: e.jahr,
    monat: e.monat,
    einzugsstelle: MINIJOB_ZENTRALE,
    formular: "Beitragsnachweis › Beitragsnachweis geringfügig Beschäftigte",
    abschnitte: [
      { titel: "Kopf", felder: kopf },
      { titel: "Beiträge und Umlagen", felder: beitraege },
      { titel: "Summe", felder: [{ name: "Gesamtsumme", wert: betragText(gesamt) }] },
    ],
    summe: gesamt,
    personen: [...new Set(abrechnungen.map((a) => `${a.person.vorname} ${a.person.nachname}`))],
    termine: beitragstermine(e.jahr, e.monat),
    hinweise,
  };
}
