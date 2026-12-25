import {
  euerKostenanteile,
  istEuerSteueranteil,
  saldierterKostenstand,
  zahlungsStand,
  type BasisPoints,
  type EuerKostenanteil,
  type Kontenrahmen,
  type TaxShare,
} from "@haben/core";
import { satzZumErloesSchluessel } from "../rechnungen/index.ts";
import type { Verrechnung } from "./euer-journal-ausgleiche.ts";
import { offenerPosten, type Buchung, type Zeile } from "./euer-journal-buchungen.ts";

export const offenerSaldo = (b: Buchung) => b.zeilen.filter((z) => offenerPosten(b.kontenrahmen, z)).reduce((s, z) => s + z.debit - z.credit, 0);

export type Rechnungskosten = Map<string, (EuerKostenanteil[] | undefined)[]>;

function kostenZusammen(a: EuerKostenanteil[] | undefined, b: EuerKostenanteil[] | undefined, vorzeichen: 1 | -1 = 1) {
  if (!a && !b) return undefined;
  const gruppen = new Map<string, EuerKostenanteil>();
  const add = (teil: EuerKostenanteil, faktor: number) => {
    const key = JSON.stringify([teil.kost1, teil.kost2]);
    gruppen.set(key, { ...teil, betrag: (gruppen.get(key)?.betrag ?? 0) + faktor * teil.betrag });
  };
  for (const teil of a ?? []) add(teil, 1);
  for (const teil of b ?? []) add(teil, vorzeichen);
  return [...gruppen.values()];
}

/** Zeile einer Rechnung; `neuerSatz`, wenn erst eine Gegenrechnung ihren Steuersatz einführt (mitNeuenSaetzen) */
type RechnungsZeile = Zeile & { neuerSatz?: BasisPoints | undefined };

const zeilenSchluessel = (z: Zeile) => `${z.account}|${z.taxCode ?? ""}`;

/**
 * Zeilen der Rechnung und je eine leere für jede Zeile der Gegenrechnungen mit einem Steuersatz, den die Rechnung nicht hat:
 * Eine Korrektur berichtigt 19 % auf 7 % (#3862). Erst darauf kann restNachVerrechnungen dieses Entgelt stellen. Ob die Rechnung
 * einen Satz hat, sagen ihre Erlöse: Die Umsatzsteuer dazu bucht bei einem Anzahlungsplan schon die Korrektur auf die Rechnung.
 * Auch diese Steuerzeile trägt deshalb `neuerSatz` und gilt nicht für Zahlungen, die ohne ihn gebucht sind.
 */
export function mitNeuenSaetzen(kr: Kontenrahmen, zeilen: Zeile[], verrechnungen: readonly Verrechnung[]): RechnungsZeile[] {
  const erloese = zeilen.filter((z) => !istEuerSteueranteil(kr, z, "sonst"));
  const saetze = new Set(erloese.flatMap((z) => (z.taxCode ? [satzZumErloesSchluessel(z.taxCode)] : [])));
  const neuerSatz = ({ taxCode }: Zeile) => {
    const satz = taxCode ? satzZumErloesSchluessel(taxCode) : undefined;
    return satz === undefined || saetze.has(satz) ? undefined : satz;
  };
  const neu = new Map<string, RechnungsZeile>();
  for (const z of verrechnungen.flatMap((v) => v.zeilen)) {
    const satz = neuerSatz(z);
    if (satz !== undefined) neu.set(zeilenSchluessel(z), { ...z, debit: 0, credit: 0, kostenanteile: undefined, neuerSatz: satz });
  }
  return [...zeilen.map((z) => ({ ...z, neuerSatz: neuerSatz(z) })), ...neu.values()];
}

/**
 * Zeilen und offener Posten einer Rechnung nach ihren Verrechnungen: Eine Verrechnung nimmt das Entgelt der Gegenrechnung
 * weg, also deren Anteil an den Zeilen; über den Rest verteilen sich die Zahlungen. Ohne diesen Schritt teilt die EÜR eine
 * Zahlung über die volle Rechnung, während die Voranmeldung sie über den Rest teilt (#877, Befund 3).
 *
 * `gebucht` ist der gespeicherte Anteil der Zahlung, für die der Rest gilt. Eine Zahlung von vor #3862 ist ohne den neuen
 * Satz gebucht; für sie bleibt der Rest wie damals, sonst änderte sich die EÜR nachträglich und wiche von der Voranmeldung ab.
 */
function restNachVerrechnungen(
  kr: Kontenrahmen,
  zeilen: RechnungsZeile[],
  gesamt: number,
  verrechnungen: readonly Verrechnung[],
  gebucht: readonly TaxShare[] | undefined,
): { zeilen: Zeile[]; gesamt: number } {
  if (verrechnungen.length === 0 || gesamt === 0) return { zeilen, gesamt };
  const saldo = zeilen.map((z) => z.debit - z.credit);
  const kosten = zeilen.map((z) => z.kostenanteile);
  const gilt = ({ neuerSatz }: RechnungsZeile) => neuerSatz === undefined || gebucht?.some((s) => s.rate === neuerSatz);
  const jeZeile = new Map(zeilen.flatMap((z, i) => (gilt(z) ? [[zeilenSchluessel(z), i] as const] : [])));
  // Falls die Gegenrechnung ein anderes Konto führt: je Steuerschlüssel die Erlös- oder die Steuerzeile mit dem größten Betrag
  const artUndSatz = (rahmen: Kontenrahmen, z: Zeile) => `${z.taxCode && istEuerSteueranteil(rahmen, z, "sonst") ? "steuer" : "entgelt"}|${z.taxCode ?? ""}`;
  const jeSatz = new Map<string, number>();
  zeilen.forEach((z, i) => {
    if (!gilt(z)) return;
    const satz = artUndSatz(kr, z);
    const alt = jeSatz.get(satz);
    if (alt === undefined || Math.abs(saldo[i]!) > Math.abs(saldo[alt]!)) jeSatz.set(satz, i);
  });
  let abgezogen = 0;
  for (const v of verrechnungen) {
    if (v.gesamt === 0 || v.betrag === 0) continue;
    // Der Anteil der Gegenrechnung an ihren eigenen Zeilen, ausgeglichen so weit wie ihr offener Posten reicht
    const anteil = zahlungsStand(v.kontenrahmen, v.zeilen, v.gesamt, Math.sign(v.gesamt) * v.betrag);
    anteil.forEach((a, i) => {
      if (a === 0) return;
      const quelle = v.zeilen[i]!;
      const ziel = jeZeile.get(zeilenSchluessel(quelle)) ?? jeSatz.get(artUndSatz(v.kontenrahmen, quelle));
      if (ziel === undefined) return;
      const korrektur = euerKostenanteile(quelle.kostenanteile, a);
      if (korrektur) {
        const bisher = kosten[ziel] ?? [{ kost1: null, kost2: null, betrag: saldo[ziel]! }];
        kosten[ziel] = kostenZusammen(bisher, korrektur);
      } else if (kosten[ziel]) {
        kosten[ziel] = euerKostenanteile(kosten[ziel], saldo[ziel]! + a);
      }
      saldo[ziel] = saldo[ziel]! + a;
      abgezogen += a;
    });
  }
  if (abgezogen === 0) return { zeilen, gesamt };
  return {
    zeilen: zeilen.map((z, i) => ({ ...z, debit: Math.max(saldo[i]!, 0), credit: saldo[i]! < 0 ? -saldo[i]! : 0, kostenanteile: kosten[i] })),
    gesamt: gesamt - abgezogen,
  };
}

type Kostenanteile = (EuerKostenanteil[] | undefined)[];

/**
 * Der unbezahlte Teil einer stornierten Rechnung, als Verrechnung mit ihrem Storno: `zeilen` der Rechnung ohne das, was ihre
 * Zahlungen (`anteile`, `kosten`) davon tragen. Vom Storno bleibt so übrig, was zu erstatten ist, mit den Sätzen, die die
 * Zahlungen hatten (zuErstatten im Bankabgleich, #3862). Zählt die EÜR je Kostenstelle, steht eine Zeile ohne mit ihrem
 * ganzen Saldo dort, sonst bliebe nach der Erstattung je Kostenstelle ein Rest.
 */
export function unbezahlterTeil(
  { kontenrahmen, zeilen, kosten }: { kontenrahmen: Kontenrahmen; zeilen: readonly Zeile[]; kosten?: Rechnungskosten | undefined },
  anteile: ReadonlyMap<string, number[]>,
): Verrechnung {
  const offen = zeilen.map((z, i) => {
    const saldo = [...anteile.values()].reduce((rest, anteil) => rest - anteil[i]!, z.debit - z.credit);
    const alle = z.kostenanteile ?? (kosten?.size ? [{ kost1: null, kost2: null, betrag: z.debit - z.credit }] : undefined);
    const kostenanteile = [...(kosten?.values() ?? [])].reduce((rest, teil) => kostenZusammen(rest, teil[i], -1), alle);
    return { ...z, debit: Math.max(saldo, 0), credit: Math.max(-saldo, 0), kostenanteile };
  });
  const gesamt = offen.reduce((summe, z) => summe + z.credit - z.debit, 0);
  return { id: "unbezahlt", kontenrahmen, zeilen: offen, gesamt, betrag: Math.abs(gesamt), position: 0 };
}

/** Ausgeglichener Betrag einer Rechnung und sein Anteil an ihren Zeilen, je Zeile auch nach Kostenstellen */
interface Stand {
  betrag: number;
  anteile: number[];
  kosten: Kostenanteile;
}

/** Anteil an den Zeilen, wenn `betrag` ausgeglichen ist */
function standBei(
  kr: Kontenrahmen,
  rahmen: { zeilen: Zeile[]; gesamt: number },
  betrag: number,
  herkunft: "importZahlung" | "sonst",
  mitKosten: boolean,
): Stand {
  const anteile = zahlungsStand(kr, rahmen.zeilen, rahmen.gesamt, betrag, herkunft);
  const kosten = mitKosten
    ? rahmen.zeilen.map(
        (z, i) =>
          euerKostenanteile(z.kostenanteile, anteile[i]!) ??
          saldierterKostenstand(z.kostenanteile, rahmen.gesamt, betrag) ?? [{ kost1: null, kost2: null, betrag: anteile[i]! }],
      )
    : [];
  return { betrag, anteile, kosten };
}

/** `a` plus oder minus `b`; die Länge gibt `a` vor */
const verrechneStand = (a: Stand, b: Stand, vorzeichen: 1 | -1): Stand => ({
  betrag: a.betrag + vorzeichen * b.betrag,
  anteile: a.anteile.map((v, i) => v + vorzeichen * b.anteile[i]!),
  kosten: a.kosten.map((k, i) => kostenZusammen(k, b.kosten[i], vorzeichen)),
});

/** Wie weit der Anteil je Steuersatz vom gespeicherten abweicht, am Entgelt gemessen */
function abstand(kr: Kontenrahmen, zeilen: readonly Zeile[], anteile: readonly number[], gebucht: readonly TaxShare[]): number {
  const entgelt = new Map<BasisPoints, number>();
  zeilen.forEach((z, i) => {
    if (!z.taxCode || istEuerSteueranteil(kr, z, "sonst")) return;
    const satz = satzZumErloesSchluessel(z.taxCode);
    entgelt.set(satz, (entgelt.get(satz) ?? 0) - anteile[i]!);
  });
  return [...entgelt].reduce((summe, [satz, betrag]) => summe + Math.abs(betrag - (gebucht.find((g) => g.rate === satz)?.base ?? 0)), 0);
}

/** Der Stand, der am besten zum gespeicherten Anteil passt; bei Gleichstand und ohne gespeicherten der erste */
function naechster(kr: Kontenrahmen, zeilen: readonly Zeile[], moeglich: readonly Stand[], gebucht: readonly TaxShare[] | undefined): Stand {
  if (!gebucht) return moeglich[0]!;
  const weite = (stand: Stand) => abstand(kr, zeilen, stand.anteile, gebucht);
  return moeglich.reduce((bester, stand) => (weite(stand) < weite(bester) ? stand : bester));
}

/**
 * Jede Teilzahlung gegen das bereits Erfasste; eine Gegenbuchung hebt genau ihre ursprünglichen Anteile auf. Verrechnungen
 * wirken wie eine Zahlung ohne Geld: Sie nehmen das Entgelt der Gegenrechnung aus dem Mix, und zwar an ihrer Stelle in der
 * Reihenfolge der Buchungen — eine Zahlung davor verteilt sich über die volle Rechnung, eine danach über den Rest (#877).
 *
 * Eine Ausbuchung nach einer Verrechnung trägt nur ihren eigenen Anteil am Rest (erfasstVorAusbuchung) oder gleicht auch
 * frühere Zahlungen aus: bei Ist, wenn sie den ganzen Rest ausbucht, und immer, wenn sie vor #3862 gebucht ist. Welches von
 * beidem, sagt ihr gespeicherter Anteil; sonst wiche die nächste Zahlung in der EÜR von der Voranmeldung ab.
 *
 * Ebenso eine Erstattung auf ein Storno, dessen Rechnung verrechnet war (`unbezahlt`, unbezahlterTeil): Sie nimmt die Sätze der
 * Zahlungen zurück, vor #3862 die des Stornos.
 */
export function rechnungsAnteile(
  kr: Kontenrahmen,
  zeilen: Zeile[],
  gesamt: number,
  ausgleiche: Buchung[],
  verrechnungen: readonly Verrechnung[] = [],
  kosten?: Rechnungskosten,
  unbezahlt?: Verrechnung,
): Map<string, number[]> {
  const gebucht = new Map<string, Stand>();
  const ausbuchungen = ausgleiche.filter((b) => b.sourceType === "ausbuchung").map((b) => b.id);
  type Ereignis = { position: number; zahlung?: Buchung; verrechnung?: Verrechnung };
  const ereignisse: Ereignis[] = [
    ...ausgleiche.map((b) => ({ position: b.position ?? Number.MAX_SAFE_INTEGER, zahlung: b })),
    ...verrechnungen.map((v) => ({ position: v.position, verrechnung: v })),
  ].sort((a, b) => a.position - b.position);
  const mitKosten = Boolean(
    kosten && [zeilen, ...verrechnungen.map((v) => v.zeilen), unbezahlt?.zeilen ?? []].some((liste) => liste.some((z) => z.kostenanteile)),
  );
  const leer: Stand = { betrag: 0, anteile: zeilen.map(() => 0), kosten: mitKosten ? zeilen.map(() => undefined) : [] };
  let aktiv: Verrechnung[] = [];
  let erfasst = leer;
  for (const e of ereignisse) {
    if (e.verrechnung) {
      const v = e.verrechnung;
      // Eine Aufhebung gibt das Entgelt ab ihrer Stelle zurück; Zahlungen davor bleiben beim damaligen Rest
      aktiv = v.hebtAuf ? aktiv.filter((a) => a.id !== v.hebtAuf) : [...aktiv, v];
      continue;
    }
    const b = e.zahlung!;
    const betrag = -offenerSaldo(b);
    const original = b.reversesId ? gebucht.get(b.reversesId) : undefined;
    const anteil = () => {
      if (original) return { ...verrechneStand(leer, original, -1), betrag };
      const standNach = (weg: readonly Verrechnung[]) => (bis: number) =>
        standBei(kr, restNachVerrechnungen(kr, zeilen, gesamt, weg, b.anteile), bis, b.sourceType === "import" ? "importZahlung" : "sonst", mitKosten);
      const stand = standNach(aktiv);
      const danach = stand(erfasst.betrag + betrag);
      const moeglich = [verrechneStand(danach, erfasst, -1)];
      if (unbezahlt) {
        const zurueck = verrechneStand(standNach([unbezahlt])(erfasst.betrag + betrag), erfasst, -1);
        // Passen beide je Steuersatz, gilt die Zahlung: Dann weicht nur die Kostenstelle ab. Ohne gespeicherten Anteil gilt das Storno.
        moeglich[b.anteile ? "unshift" : "push"](zurueck);
      }
      if (b.sourceType === "ausbuchung" && verrechnungen.some((v) => v.position < e.position)) {
        const ausgebucht = ausbuchungen.flatMap((id) => gebucht.get(id) ?? []).reduce((summe, teil) => verrechneStand(summe, teil, 1), leer);
        moeglich.push(verrechneStand(danach, verrechneStand(stand(erfasst.betrag - ausgebucht.betrag), ausgebucht, 1), -1));
      }
      return naechster(kr, zeilen, moeglich, b.anteile);
    };
    const dieser = anteil();
    gebucht.set(b.id, dieser);
    erfasst = verrechneStand(erfasst, dieser, 1);
    if (mitKosten) kosten!.set(b.id, dieser.kosten);
  }
  return new Map([...gebucht].map(([id, stand]) => [id, stand.anteile]));
}
