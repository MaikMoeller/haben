import { andererMix, kalenderjahr, recordedTaxShares, type InvoiceTotals } from "@haben/core";
import { inArray, sql } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { restNachOffenen } from "../bank/index.ts";
import { invoiceTaxReader, invoiceTotalsById, refundOnly } from "../rechnungen/index.ts";
import {
  ausgleicheZu,
  fehlerJe,
  imJahr,
  rechnungenMitStaenden,
  spaeterAusgeglichen,
  standDer,
  zahlungenMitErstattungen,
  type Ausgleich,
  type Damals,
  type Geprueft,
  type MitStaenden,
} from "./abgleich-neuer-satz.ts";
import { nachgebuchtHinweis, type VerrechnungsZeile } from "./abgleich-steuerumbuchung.ts";

/*
 * Vorgang gegen Buchung: Skonto und Forderungsausfall nach einer Rechnungskorrektur, von vor #3862 und #3906. Sie mindern nur
 * ihren Anteil an den Entgelten nach der Korrektur, ob sie noch offen oder schon verrechnet ist (§ 17 Abs. 1 und Abs. 2 Nr. 1
 * UStG). Früher trugen sie zusätzlich den Unterschied der Zahlungen davor zu diesem Rest. Haben ändert diese Buchungen nicht
 * von selbst, der Abgleich nennt sie.
 *
 * Nachgerechnet wird jede Ausbuchung einer solchen Rechnung aus dem Stand, der beim Buchen galt (`fehlerJe`), gegen die
 * früheren, wie sie gebucht sind. So gleicht nur eine richtig gebuchte den Fehler einer früheren aus.
 *
 * Bei Ist meldet nicht die Ausbuchung, sondern die Zahlung danach, und zwar um denselben Betrag in die andere Richtung falsch.
 * Genannt werden deshalb die Zahlungen des Jahres; solange keine folgt, die Ausbuchung, denn noch lässt sie sich ohne Folgen
 * berichtigen.
 *
 * Bei Soll mit Leistungsdatum bucht der Anzahlungsplan die Steuer. Nahm die Korrektur einen Satz ganz zurück, fehlte dem Anteil
 * die Zeile dazu, und der Plan verteilt ihn bis zur Verrechnung über die volle Rechnung (recordedTaxShares). Hier zählt deshalb,
 * was der Plan liest. Die Verrechnung berichtigt das im Monat der Ausbuchung, nach dem Abschluss des Jahres aber erst an ihrem
 * eigenen Tag (nochZuBuchen in advance-vat.ts); dann bleibt das Jahr der Ausbuchung falsch.
 *
 * Die alte Aufteilung rundete manchmal um einen Cent anders. Das ist kein Fehler, bis zu einem Cent je Ausbuchung bleibt
 * ungenannt.
 *
 * Nicht geprüft sind Ausbuchungen ohne gespeicherten Anteil, Kursdifferenzen und Ausbuchungen neben einer offenen Korrektur mit
 * einem neuen Satz; diese weist Haben beim Ausbuchen ab. Hat eine Version vor #2136 mehr ausgebucht, als nach der offenen
 * Korrektur übrig war, nennt der Abgleich die Rechnung, rechnet das erwartete Entgelt aber mit dem zu hohen Betrag. Sind bei
 * Ist zwei Ausbuchungen entgegengesetzt falsch und die Zahlungen danach in zwei Jahren, kann das spätere als Ausgleich des
 * früheren gelten; genannt ist die Rechnung dann nur im früheren.
 */

type OffeneKorrektur = { id: string; open: number; verrechnet: number };
/** Je Skonto und Forderungsausfall nach einer Korrektur die Rechnung und die Korrekturen, die beim Buchen noch offen waren */
type BeimAusbuchen = Map<string, { rechnung: string; offene: OffeneKorrektur[] }>;

async function korrekturenBeimAusbuchen(q: Db | Tx): Promise<BeimAusbuchen> {
  const rows = await q.execute<{ ausbuchung: string; rechnung: string; id: string; offen: string; verrechnet: string }>(sql`
    select w.id as ausbuchung, w.invoice_id as rechnung, k.id, k.gross - e.erledigt as offen, e.verrechnet
    from write_offs w
    join invoices k on k.corrects_id = w.invoice_id and k.kind = 'korrektur' and k.status = 'final' and k.locked_at < w.created_at
    cross join lateral (
      select coalesce(sum(x.amount), 0) as erledigt, coalesce(-sum(x.amount) filter (where x.gegen = w.invoice_id), 0) as verrechnet
      from (
        select amount, created_at, null::uuid as gegen from allocations where invoice_id = k.id
        union all select amount, created_at, null from cash_entries where invoice_id = k.id
        union all select amount, created_at, null from write_offs where invoice_id = k.id
        union all select amount, created_at, counter_invoice_id from invoice_settlements where invoice_id = k.id
      ) x where x.created_at < w.created_at
    ) e
    where w.kind in ('skonto', 'forderungsausfall') and w.reverses_id is null and w.tax_shares is not null`);
  const result: BeimAusbuchen = new Map();
  for (const { ausbuchung, rechnung, id, offen, verrechnet } of rows) {
    const offene = result.get(ausbuchung)?.offene ?? [];
    const korrektur = { id, open: Number(offen), verrechnet: Number(verrechnet) };
    result.set(ausbuchung, { rechnung, offene: korrektur.open < 0 ? [...offene, korrektur] : offene });
  }
  return result;
}

/** Was beim Buchen eines Ausgleichs galt, mit den damals offenen Korrekturen; `imPlan`: die Stände, über die der Plan Ausbuchungen liest */
function standBeimBuchen(
  { totals, mixe }: MitStaenden,
  beimAusbuchen: BeimAusbuchen,
  korrekturen: ReadonlyMap<string, InvoiceTotals>,
  imPlan: InvoiceTotals[] | null,
) {
  return (a: Ausgleich): Damals => {
    const offene = beimAusbuchen.get(a.id)?.offene ?? [];
    const nachOffenen = offene.length > 0 ? restNachOffenen(totals, offene, korrekturen) : totals;
    const staende = mixe(a.verrechnungenDavor);
    const rest = nachOffenen ? mixe(a.verrechnungenDavor, nachOffenen)[0]! : staende[0]!;
    return {
      rest,
      geaendert: [rest, ...staende].some((mix) => andererMix(totals, mix)),
      nachrechnen: !a.zahlung && !a.kursdifferenz && a.anteile !== null && nachOffenen !== null,
      gebucht:
        imPlan && !a.zahlung ? recordedTaxShares(totals, a.betrag, a.anteile, imPlan) : (a.anteile ?? recordedTaxShares(totals, a.betrag, null, staende)),
    };
  };
}

/** Was von einer Rechnung im Jahr falsch gemeldet ist; bei Ist ersatzweise die Ausbuchung, deren Fehler noch keine Zahlung trägt */
function falschImJahr(ausbuchungen: readonly Geprueft[], zahlungen: readonly Geprueft[], year: number, ist: boolean) {
  const alle = [...ausbuchungen, ...zahlungen];
  const meldende = ist ? zahlungen : ausbuchungen;
  const gemeldet = standDer(imJahr(meldende, year), alle, { gegenlaeufig: ist, meldende });
  const wartet = ist && !gemeldet && standDer(alle, alle) ? standDer(ausbuchungen, alle) : null;
  const stand = gemeldet ?? wartet;
  // Je Ausbuchung bis zu einem Cent ist Rundung
  if (!stand || kalenderjahr(stand.letzte) !== year || stand.abweichend.every((z) => Math.abs(z.fehler) <= ausbuchungen.length)) return null;
  return {
    ...stand,
    name: ist && gemeldet ? "Zahlung nach der Ausbuchung" : "Ausbuchung nach der Korrektur",
    ausgeglichen: spaeterAusgeglichen(meldende, year, stand.abweichend),
  };
}

/**
 * Je Rechnung und Satz das Entgelt, das ihre Ausbuchungen im Jahr mindern (bei Ist: ihre Zahlungen tragen), gegen das ohne den
 * Fehler der Ausbuchungen nach einer Korrektur. Steht im Monat der letzten falschen Buchung.
 *
 * Aus dem Abgleich desselben Jahres kommen `ohneNeuenSatz` (zahlungenOhneNeuenSatz): Was dort steht, steht hier nicht noch
 * einmal. Und `umbuchungen` (verrechneteSteuerumbuchungen): Weicht das Journal des Jahres vom heutigen Plan ab, ist eine
 * spätere Verrechnung dort nicht angekommen, und es gilt, was der Plan am Jahresende las.
 */
export async function ausbuchungenNachKorrektur(
  year: number,
  q: Db | Tx,
  { ohneNeuenSatz, umbuchungen }: Record<"ohneNeuenSatz" | "umbuchungen", readonly VerrechnungsZeile[]>,
): Promise<VerrechnungsZeile[]> {
  const beimAusbuchen = await korrekturenBeimAusbuchen(q);
  if (beimAusbuchen.size === 0) return [];
  const taxes = invoiceTaxReader(q);
  const korrekturen = await invoiceTotalsById([...new Set([...beimAusbuchen.values()].flatMap((o) => o.offene.map((k) => k.id)))], q);
  const rechnungen = await rechnungenMitStaenden(inArray(schema.invoices.id, [...new Set([...beimAusbuchen.values()].map((o) => o.rechnung))]), q);
  const result: VerrechnungsZeile[] = [];
  for (const rechnung of rechnungen) {
    const { invoice, gruppe, mixe, mixeBisJahresende } = rechnung;
    const steht = (zeilen: readonly VerrechnungsZeile[]) => zeilen.some((zeile) => zeile.schluessel.startsWith(`rechnung:${invoice.id}:`));
    if (steht(ohneNeuenSatz)) continue;
    const ist = await taxes.paymentsReportVat(invoice);
    const imPlan = steht(umbuchungen) ? mixeBisJahresende(year) : mixe(Number.POSITIVE_INFINITY);
    const damals = standBeimBuchen(rechnung, beimAusbuchen, korrekturen, ist || refundOnly(invoice) ? null : imPlan);
    const geprueft = fehlerJe(await ausgleicheZu(gruppe, q), damals, ist);
    const ausbuchungen = geprueft.filter((g) => !g.ausgleich.zahlung && !g.ausgleich.kursdifferenz);
    const falsch = falschImJahr(ausbuchungen, await zahlungenMitErstattungen(geprueft, rechnung, q), year, ist);
    if (!falsch) continue;
    for (const { satz, gebucht, fehler } of falsch.abweichend)
      result.push({
        zeitraum: falsch.letzte.slice(0, 7),
        posten: `Rechnung ${invoice.number ?? "ohne Nummer"} (${falsch.name}): Entgelt zu ${satz / 100} %`,
        schluessel: `rechnung:${invoice.id}:ausbuchung-korrektur:${satz}`,
        journal: gebucht,
        vorgang: gebucht - fehler,
        ...(falsch.ausgeglichen ? { hinweis: nachgebuchtHinweis(invoice.number, year) } : {}),
      });
  }
  return result;
}
