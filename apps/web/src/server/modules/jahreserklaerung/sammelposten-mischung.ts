import { betriebeAktiv, ordneBetriebeZu, SAMMELPOSTEN_MIN } from "@haben/core";
import { and, asc, between, eq, exists, isNull, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type Anschaffung, type SammelpostenMischung, sammelpostenMischungen, sammelpostenMischungText } from "../../../lib/sammelposten-mischung.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { type Belegposition, positionenJeBeleg } from "../belege/index.ts";
import { sammelpostenAnschaffungen } from "../buchhaltung/index.ts";
import { listBetriebe } from "../kostenstellen/index.ts";
import { type Company, loadCompany, wirtschaftsjahrDerFirma } from "../stammdaten/index.ts";
import type { Issue } from "./typen.ts";

/**
 * Wo im Wirtschaftsjahr neben einem Sammelposten etwas anders abgesetzt ist (#3923), je Betrieb: Anlagen aus dem
 * Verzeichnis und Belege der Kategorie „Hardware“, die dort nicht stehen (§ 6 Abs. 2 und 2a EStG).
 */
export async function sammelpostenMischungImJahr(year: number, q: Db | Tx = db): Promise<SammelpostenMischung[]> {
  const anlagen = await sammelpostenAnschaffungen(year, q);
  if (anlagen.length === 0) return [];
  const company = await loadCompany(q);
  const anschaffungen = [
    ...anlagen.map(({ name, method, kost1Id }) => ({ name, kost1Id, sammelposten: method === "sammelposten" })),
    ...(await hardwareAusBelegen(year, company, q)),
  ];
  return sammelpostenMischungen(await mitBetrieb(anschaffungen, company, q));
}

/** Hinweise einer Erklärung für `year`; sie sperren nichts */
export const sammelpostenHinweise = (mischungen: readonly SammelpostenMischung[], year: number): (Issue & { link: "/anlagen"; bereich?: undefined })[] =>
  mischungen.map((m) => ({ tone: "hinweis", text: sammelpostenMischungText(m, { gekuerzt: true }), link: "/anlagen", jahr: year }));

/**
 * Positionen der Kategorie „Hardware (GWG bis 800 € netto)“ über 250 € netto, gebucht im Wirtschaftsjahr und nicht storniert.
 * Ohne Obergrenze: Über 800 € sind es mehrere Geräte in einer Position, ihre Werte kennt Haben nicht.
 */
async function hardwareAusBelegen(year: number, company: Company, q: Db | Tx) {
  const { von, bis } = wirtschaftsjahrDerFirma(company, year);
  const d = schema.documents;
  const s = schema.documentSplits;
  const e = schema.journalEntries;
  const storno = alias(e, "storno");
  // Der Tag der Buchung wie bei einer Anlage aus einem Beleg. Aus einem anderen Programm übernommene Belege haben keine eigene
  // Buchung oder eine am Tag der Übernahme (legacy-open-uebernahme.ts); für sie zählt das Belegdatum.
  const tag = sql<string>`coalesce(case when ${d.lexofficeVoucherId} is null then ${e.date} end, ${d.documentDate})`;
  const belege = await q
    .select({ id: d.id, supplierName: d.supplierName, invoiceNumber: d.invoiceNumber })
    .from(d)
    .leftJoin(e, and(eq(e.sourceType, "document"), eq(e.sourceId, d.id), isNull(e.reversesId)))
    .where(
      and(
        eq(d.status, "gebucht"),
        between(tag, von, bis),
        or(
          eq(d.category, "hardware"),
          exists(
            q
              .select({ id: s.id })
              .from(s)
              .where(and(eq(s.documentId, d.id), eq(s.category, "hardware"))),
          ),
        ),
        notExists(q.select({ id: storno.id }).from(storno).where(eq(storno.reversesId, e.id))),
      ),
    )
    .orderBy(asc(tag), asc(d.uploadedAt), asc(d.id));
  const positionen = await positionenJeBeleg(
    belege.map((beleg) => beleg.id),
    q,
  );
  return belege.flatMap(({ id, supplierName, invoiceNumber }) => {
    const name = ["Beleg", supplierName, invoiceNumber].filter(Boolean).join(" ");
    return hardwareUeberGrenze(positionen.get(id) ?? []).map(({ kost1Id }) => ({ name, kost1Id, sammelposten: false }));
  });
}

/** Der abgespaltene Privatanteil gehört zu den Kosten des Geräts; `parentId` ist der Platz seiner Ausgangsposition ab 1 */
function hardwareUeberGrenze(positionen: readonly Belegposition[]) {
  const netto = (platz: number) => positionen.filter((p) => p.parentId === platz).reduce((summe, p) => summe + p.net, positionen[platz - 1]!.net);
  return positionen.filter((p, i) => p.category === "hardware" && netto(i + 1) >= SAMMELPOSTEN_MIN);
}

/** Betrieb nach KOST1, ohne sie oder mit einer ohne Betrieb der für Buchungen ohne KOST1 (#484); ohne Betriebe null */
async function mitBetrieb<A extends { kost1Id?: string | null }>(
  anschaffungen: readonly A[],
  company: Company,
  q: Db | Tx,
): Promise<(A & Pick<Anschaffung, "betrieb">)[]> {
  if (!betriebeAktiv(company)) return anschaffungen.map((a) => ({ ...a, betrieb: null }));
  const betriebe = await listBetriebe(q);
  const cc = schema.costCenters;
  const jeKost1 = new Map((await q.select({ id: cc.id, betriebId: cc.betriebId }).from(cc)).map((k) => [k.id, k.betriebId]));
  const zuordnung = ordneBetriebeZu(anschaffungen, jeKost1, betriebe);
  const namen = new Map(betriebe.map((b) => [b.id, { id: b.id, name: b.name }]));
  return anschaffungen.map((a) => ({ ...a, betrieb: namen.get(zuordnung.get(a)?.id ?? "") ?? null }));
}
