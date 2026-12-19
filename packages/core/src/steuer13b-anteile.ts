import { roundHalfAwayFromZero, type Cents } from "./money.ts";
import { ACCOUNTS, REVERSE_CHARGE_IN, side, type Kontenrahmen, type PostingLine } from "./posting.ts";
import { nachKost1, type Kost1Betrag } from "./steuer-kost1.ts";

/*
 * Steuer nach § 13b Abs. 1 UStG, die beim Buchen geparkt ist (#2181): Die Leistung wird in einem Monat nach dem
 * Belegmonat ausgeführt, die Steuer entsteht mit dessen Ablauf, wird vorher gezahlt, insoweit mit Ablauf des Monats der
 * Zahlung (§ 13b Abs. 4 Satz 2 UStG, UStAE 13b.12 Abs. 3). Hier stehen der Anteil eines erledigten Betrags und die
 * Umbuchung, die ihn in die Voranmeldung bringt; wann gebucht wird, entscheidet die App.
 *
 * Anders als paidTaxShares: Dort ist die Bemessungsgrundlage einer Zahlung der Betrag ohne die Steuer darin. Bei § 13b
 * zahlt man nur netto (gross = Netto), die Steuer geht ans Finanzamt; jeder Teil ist deshalb einfach anteilig.
 */

/** Gebuchte bzw. umzubuchende Steuer nach § 13b eines Belegs: Bemessungsgrundlage (Kz 46), Steuer (Kz 47), abziehbar (Kz 67) */
export interface Steuer13b {
  base: Cents;
  tax: Cents;
  abziehbar: Cents;
}

/**
 * Anteil an `gesamt`, wenn `erledigt` von `gross` gezahlt, verrechnet oder ausgebucht ist; begrenzt auf 0 bis `gross`.
 * Kumuliert: Der Anteil eines weiteren Ausgleichs ist anteil13b(nachher) − anteil13b(vorher), so ergeben alle zusammen
 * genau den gebuchten Betrag (drei Drittel von 190,00 € sind 63,33 + 63,34 + 63,33 €).
 */
export function anteil13b(gesamt: Steuer13b, gross: Cents, erledigt: Cents): Steuer13b {
  if (gross <= 0) return { base: 0, tax: 0, abziehbar: 0 };
  const teil = Math.max(0, Math.min(gross, erledigt));
  const anteil = (wert: Cents) => roundHalfAwayFromZero((wert * teil) / gross);
  return { base: anteil(gesamt.base), tax: anteil(gesamt.tax), abziehbar: anteil(gesamt.abziehbar) };
}

/**
 * Umbuchung eines Anteils in die Voranmeldung: Soll „Umsatzsteuer in Folgeperiode fällig“ an Haben Umsatzsteuer § 13b mit
 * der Bemessungsgrundlage an dieser Zeile (Kz 46/47), Soll Vorsteuer § 13b an Haben Zwischenkonto (Kz 67). Ein negativer
 * Anteil dreht die Seiten und die Bemessungsgrundlage. Ohne Betrag keine Zeile.
 */
export function steuer13bUmbuchung(anteil: Steuer13b, kontenrahmen: Kontenrahmen, teile?: readonly Teil13b[]): PostingLine[] {
  const a = ACCOUNTS[kontenrahmen];
  const code = REVERSE_CHARGE_IN.eu.code;
  const lines: PostingLine[] = [];
  const je = teile13b(anteil, teile);
  for (const { kost1, base, tax, abziehbar } of je) {
    // Mehrere Teile je KOST1 (#484): alle Zeilen tragen dieselbe `euerGruppierung`, DATEV fasst sie je Konto wieder zusammen
    const kennung: Partial<PostingLine> = { ...(kost1 ? { kost1 } : {}), ...(je.length > 1 ? { euerGruppierung: 0 } : {}) };
    if (tax !== 0) lines.push({ ...side(a.ustRcNochNichtEntstanden, tax, true, code), ...kennung });
    // Ein Rest nur in der Bemessungsgrundlage (Rundung kleiner Teilzahlungen) steht als Zeile ohne Betrag
    if (tax !== 0 || base !== 0) lines.push({ ...side(a.ustRc, tax, false, code), basis: base, ...kennung });
    if (abziehbar !== 0) {
      lines.push({ ...side(a.vorsteuerRc, abziehbar, true, "VSt13b"), ...kennung });
      lines.push({ ...side(a.vorsteuerNochNichtAbziehbar, abziehbar, false, "VSt13b"), ...kennung });
    }
  }
  return lines;
}

/** Ein Teil der Umbuchung, der auf eine KOST1 entfällt (#484) */
export type Teil13b = Steuer13b & { kost1: string | null };

/** Die Teile, wenn sie genau den Anteil ergeben und eine KOST1 tragen; sonst der Anteil als ein Teil ohne KOST1 */
function teile13b(anteil: Steuer13b, teile: readonly Teil13b[] | undefined): Teil13b[] {
  const summe = (feld: keyof Steuer13b) => teile?.reduce((s, t) => s + t[feld], 0);
  const geht = teile && summe("base") === anteil.base && summe("tax") === anteil.tax && summe("abziehbar") === anteil.abziehbar;
  return teile && geht && teile.some((t) => t.kost1) ? [...teile] : [{ kost1: null, ...anteil }];
}

/**
 * Teilt einen Anteil nach `gewichte` (Stand der geparkten Steuer je KOST1): Bemessungsgrundlage und Steuer nach den Gewichten
 * der Steuer, der abziehbare Teil nach denen der Vorsteuer (#484). Ohne KOST1 in den Gewichten ein Teil ohne KOST1.
 */
export function teile13bNachGewichten(anteil: Steuer13b, gewichte: { steuer: readonly Kost1Betrag[]; vorsteuer: readonly Kost1Betrag[] }): Teil13b[] {
  if (![...gewichte.steuer, ...gewichte.vorsteuer].some((g) => g.kost1)) return [{ kost1: null, ...anteil }];
  const teile = new Map<string | null, Teil13b>();
  const buchen = (feld: keyof Steuer13b, betrag: Cents, g: readonly Kost1Betrag[]) => {
    for (const t of nachKost1(betrag, g))
      teile.set(t.kost1, { ...(teile.get(t.kost1) ?? { kost1: t.kost1, base: 0, tax: 0, abziehbar: 0 }), [feld]: t.betrag });
  };
  const vorsteuer = gewichte.vorsteuer.length > 0 ? gewichte.vorsteuer : gewichte.steuer;
  buchen("base", anteil.base, gewichte.steuer);
  buchen("tax", anteil.tax, gewichte.steuer);
  buchen("abziehbar", anteil.abziehbar, vorsteuer);
  return [...teile.values()];
}
