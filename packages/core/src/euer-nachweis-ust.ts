import { euerKostenanteile, saldierterKostenstand } from "./euer-kostenanteile.ts";
import type { EuerKontoBetrag } from "./journal-euer.ts";
import { ACCOUNTS } from "./kontenplan.ts";

/**
 * Das Konto der fälligen Umsatzsteuer für „Umsatzsteuer nicht fällig“ zu 19 % und 7 %, sonst das Konto selbst, auch ein Sammelkonto
 * aus einem Import (SKR03 1760, SKR04 3810), das keinen Satz nennt
 */
function faelligesKonto({ kontenrahmen, konto }: EuerKontoBetrag): string {
  const { ust, ustNichtFaellig } = ACCOUNTS[kontenrahmen];
  if (konto === ustNichtFaellig[1900]) return ust[1900];
  return konto === ustNichtFaellig[700] ? ust[700] : konto;
}

function zusammen(teile: readonly EuerKontoBetrag[], konto: string): EuerKontoBetrag {
  const betrag = teile.reduce((summe, k) => summe + k.betrag, 0);
  const ergebnis = { zeile: teile[0]!.zeile, kontenrahmen: teile[0]!.kontenrahmen, konto, betrag };
  if (!teile.some((k) => k.kostenanteile)) return ergebnis;
  const kosten = teile.flatMap((k) => k.kostenanteile ?? [{ kost1: null, kost2: null, betrag: k.betrag }]);
  // Beide geben hier den vollen Betrag je KOST-Paar; die zweite, wenn sich die Paare zusammen aufheben
  return { ...ergebnis, kostenanteile: euerKostenanteile(kosten, betrag) ?? saldierterKostenstand(kosten, 1, 1) };
}

/**
 * Kontennachweis eines Beitrags zur EÜR mit der vereinnahmten Umsatzsteuer auf dem Konto der fälligen Steuer, je Konto ein Betrag. Was
 * bezahlt ist, ist auch entstanden (§ 13 Abs. 1 Nr. 1 Buchst. a und b UStG, https://www.gesetze-im-internet.de/ustg_1980/__13.html).
 * Haben bucht es je nach Leistungsdatum mit der Zahlung, vor oder nach ihr um, und die Umbuchung steht auch in den Zeilen der Rechnung,
 * die eine Zahlung anteilig ausgleicht: Je Buchungszeile zählte sie doppelt, und ein Teil bliebe auf „nicht fällig“.
 */
export function mitFaelligerUst(konten: readonly EuerKontoBetrag[]): EuerKontoBetrag[] {
  const steuer = new Map<string, EuerKontoBetrag[]>();
  for (const k of konten) {
    if (k.zeile !== "vereinnahmteUst") continue;
    const key = `${k.kontenrahmen}|${faelligesKonto(k)}`;
    steuer.set(key, [...(steuer.get(key) ?? []), k]);
  }
  return [
    ...konten.filter((k) => k.zeile !== "vereinnahmteUst"),
    ...[...steuer.values()]
      .map((teile) => zusammen(teile, faelligesKonto(teile[0]!)))
      .filter((k) => k.betrag !== 0 || k.kostenanteile?.some((teil) => teil.betrag !== 0)),
  ];
}
