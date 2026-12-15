import { berichtigung15aSummen, NUTZUNGSAENDERUNG_15A, type Berichtigung15a, type Berichtigung15aGrund, type Cents } from "@haben/core";
import type { XmlNode } from "./erklaerung.ts";
import { elsterZeichen } from "./nachricht.ts";
import { elsterDecimal } from "./xml.ts";

/*
 * Berichtigung des Vorsteuerabzugs nach § 15a UStG in der Umsatzsteuererklärung (Ber_VoSt_15a, #3144). Feldkennungen,
 * Reihenfolge und Regeln aus der ERiC-Jahresdokumentation E50 2026 und E50-2026.xsd (ERiC 45.2.6.0):
 * - Die Summen E3008901 und E3008902 (Kz 357 und 359, Vordruck 2026, Zeile 108) stehen genau dann da, wenn eine Zeile darunter einen Betrag hat
 *   (Fehler USt_30371/30381, USt_30902/30903), und gehen als E3010001 bzw. E3009701 in die Berechnung (USt_30160/30170).
 * - Die Art der Wirtschaftsgüter (Aend_Verh) folgt aus den Zeilen mit Betrag (Hinweise USt_30925 bis 30930).
 * - „Nutzungsänderung, und zwar“ (E3007901) steht genau dann da, wenn eine ihrer Unterarten gewählt ist (USt_30933/30934),
 *   die Begründung genau mit „andere Gründe“ (USt_30935/30936).
 * - Eine eigene Zeile für den Wechsel im Rahmen der Kleinunternehmer-Regelung (E3007804) hat der Vordruck erst ab 2025; bis
 *   2024 gehört er zum Wechsel der Besteuerungsform nach § 15a Abs. 7 UStG in der bis 2024 geltenden Fassung, die auch § 19
 *   nannte (E3007803, E50-2023.xsd und E50-2024.xsd); seit dem JStG 2024 nennt Abs. 7 nur noch die Durchschnittssätze nach §§ 23a, 24.
 * Grundstücke, die im Jahr erstmals verwendet wurden (Grdst_erstm_Verw), übermittelt Haben nicht.
 */

/** Feldkennung je Grund: Grund_Aend_Verh, die drei Nutzungsänderungen unter Nutz_aend */
const GRUND_FELD: Record<Berichtigung15aGrund, string> = {
  veraeusserung: "E3007801",
  entnahme: "E3007802",
  besteuerungsform: "E3007803",
  kleinunternehmer: "E3007804",
  vermietung: "E3008001",
  eigennutzung: "E3008202",
  andere: "E3008401",
};

const betrag = (feld: string, cents: Cents): XmlNode | false => cents !== 0 && [feld, elsterDecimal(cents)];
const ja = (feld: string, wert: boolean, zeichen: "1" | "X"): XmlNode | false => wert && [feld, zeichen];

/** Begründung in einer Zeile (StringBaseCType verbietet Zeilenumbrüche), höchstens 999 Zeichen */
const begruendung = (text: string) => elsterZeichen(text.replace(/\s+/g, " ").trim(), "Begründung der Nutzungsänderung").slice(0, 999);

/** Der Abschnitt Ber_VoSt_15a; ohne Betrag entfällt er */
export function ust2aBerichtigung15a(b: Berichtigung15a | undefined, year: number): XmlNode | false {
  const { abziehbar, zurueck } = berichtigung15aSummen(b);
  if (!b || (abziehbar === 0 && zurueck === 0)) return false;
  const gewaehlt = (grund: Berichtigung15aGrund) => b.gruende.includes(grund);
  const hat = (grund: Berichtigung15aGrund) =>
    year <= 2024 && grund === "besteuerungsform" ? gewaehlt(grund) || gewaehlt("kleinunternehmer") : gewaehlt(grund);
  const grundZeilen: readonly Berichtigung15aGrund[] = [
    "veraeusserung",
    "entnahme",
    "besteuerungsform",
    ...(year <= 2024 ? [] : ["kleinunternehmer" as const]),
  ];
  const andere = hat("andere") && Boolean(b.begruendung?.trim());
  return [
    "Ber_VoSt_15a",
    [
      [
        "Aend_Verh",
        [
          ja("E3007601", b.grundstueckeAbziehbar !== 0 || b.grundstueckeZurueck !== 0, "1"),
          ja("E3008501", b.andereAbziehbar !== 0 || b.andereZurueck !== 0, "1"),
          ja("E3008601", b.einmaligAbziehbar !== 0 || b.einmaligZurueck !== 0, "1"),
        ],
      ],
      [
        "Grund_Aend_Verh",
        [
          ...grundZeilen.map((g) => ja(GRUND_FELD[g], hat(g), "X")),
          [
            "Nutz_aend",
            [
              ja("E3007901", NUTZUNGSAENDERUNG_15A.some(hat), "X"),
              ...NUTZUNGSAENDERUNG_15A.map((g) => ja(GRUND_FELD[g], hat(g), "X")),
              andere && ["E3008402", begruendung(b.begruendung!)],
            ],
          ],
        ],
      ],
      [
        "VoSt_Ber_Betr",
        [
          [
            "Tabelle",
            [
              betrag("E3008701", b.grundstueckeAbziehbar),
              betrag("E3008702", b.grundstueckeZurueck),
              betrag("E3008801", b.andereAbziehbar),
              betrag("E3008802", b.andereZurueck),
              betrag("E3008803", b.einmaligAbziehbar),
              betrag("E3008804", b.einmaligZurueck),
              ["VoSt_Ber_Betr_Sum", [betrag("E3008901", abziehbar), betrag("E3008902", zurueck)]],
            ],
          ],
        ],
      ],
    ],
  ];
}
