import { roundHalfAwayFromZero, type Cents } from "@haben/core";
import { render, type XmlNode } from "./erklaerung.ts";

/*
 * Der steuerliche Gewinn für Anlage G bzw. S der Einkommensteuererklärung (#2739). Die Erklärung selbst gibt man in
 * Mein ELSTER ab; Haben liefert nur diesen betrieblichen Teil, den die Erweiterung (apps/elster-helfer) einträgt. Das
 * XML wird nie gesendet, elsterFelder liest daraus nur die Kennungen. Feldkennungen und Aufbau wie in E10-2025.xsd der
 * Jahresdokumentation der Finanzverwaltung.
 */

export interface EstGewinn {
  einkunftsart: "gewerbe" | "selbstaendig";
  taetigkeit: string;
  /** Steuerlicher Gewinn nach der Gewinnermittlung des Jahres, ein Verlust negativ. */
  betrag: Cents;
}

/** Anlage G (Gewerbe) bzw. S (freiberuflich) mit Tätigkeit und Gewinn in vollen Euro, für Person A */
export function gewinnAnlage(gewinn: EstGewinn): XmlNode {
  const euro = String(roundHalfAwayFromZero(gewinn.betrag / 100));
  if (gewinn.einkunftsart === "gewerbe") {
    return [
      "G",
      [
        ["Person", "PersonA"],
        [
          "Gew",
          [
            [
              "Einz_U",
              [
                [
                  "Betr_1_2",
                  [
                    ["E0800301", gewinn.taetigkeit.trim() || "Gewerbebetrieb"],
                    ["E0800302", euro],
                  ],
                ],
              ],
            ],
          ],
        ],
      ],
    ];
  }
  return [
    "S",
    [
      ["Person", "PersonA"],
      [
        "Gewinn",
        [
          [
            "Freiber_T",
            [
              ["E0803101", gewinn.taetigkeit.trim() || "Freiberufliche Tätigkeit"],
              ["E0803202", euro],
            ],
          ],
        ],
      ],
    ],
  ];
}

/** Nutzdaten mit nur der Anlage G bzw. S, zum Auslesen der Felder für Mein ELSTER */
export function estGewinnNutzdaten(year: number, gewinn: EstGewinn): string {
  return [
    "<Nutzdaten>",
    `<E10 xmlns="http://finkonsens.de/elster/elstererklaerung/est/e10/v${year}" version="${year}">`,
    ...render(gewinnAnlage(gewinn), "  "),
    "</E10>",
    "</Nutzdaten>",
  ].join("\n");
}
