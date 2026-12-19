import { archiveVoucherOf, type SevExport, type SevExportFile } from "@haben/import";
import { sql } from "drizzle-orm";
import { db, type Db, type Tx } from "../../db/index.ts";
import { sniff } from "../../storage.ts";
import { effectiveDirection } from "../auswertungen/index.ts";
import { datevVoucherNumberMatches } from "./datev-belegnummer.ts";

type Richtung = "einnahme" | "ausgabe";
type BildVerweis = { nummer: string; datum: string; guid: string; richtung: Richtung };
const MAX_HINWEISE = 50;

export function sevdeskExportHinweise(exportHinweise: string[], ergaenzung: string[]) {
  // Hinweise zur eindeutigen Zuordnung zuerst zeigen, auch wenn der Leser viele Dateinamen meldet.
  return { hints: [...ergaenzung, ...exportHinweise].slice(0, MAX_HINWEISE), hintCount: ergaenzung.length + exportHinweise.length };
}

type Treffer = { index: number; voucherId: string; hatDatei: boolean; richtung: Richtung };

export async function sevdeskApiYears(q: Db | Tx = db): Promise<number[]> {
  // Kein Buchungsjahr: Jahre der importierten sevdesk-Belege
  const rows = await q.execute<{ year: number }>(
    sql`select distinct extract(year from date)::int as year from lexoffice_vouchers where source = 'sevdesk' order by 1`,
  );
  return [...rows].map((r) => Number(r.year));
}

function bildVerweise(exp: SevExport, apiYears: readonly number[]) {
  const jahre = new Set(apiYears);
  const verweise = new Map<string, BildVerweis>();
  for (const voucher of exp.vouchers) {
    if (!voucher.guid) continue;
    const { direction: richtung } = archiveVoucherOf(exp, voucher);
    for (const { booking } of voucher.lines) {
      // Eine GUID kann bei wiederkehrenden Belegen an mehreren Monatsdaten vorkommen. Maßgeblich ist die Belegzeile.
      // Kein Buchungsjahr: Jahr eines importierten sevdesk-Belegs
      if (!booking.voucherField1.trim() || !jahre.has(Number(booking.date.slice(0, 4))) || !/^BEDI\s+"/i.test(booking.documentLink)) continue;
      const verweis = { nummer: booking.voucherField1, datum: booking.date, guid: voucher.guid, richtung };
      verweise.set(JSON.stringify(verweis), verweis);
    }
  }
  return [...verweise.values()];
}

async function apiTreffer(q: Db | Tx, verweise: readonly BildVerweis[]) {
  const eingabe = verweise.map(({ nummer, datum }, index) => ({ index, nummer, datum }));
  return q.execute<Treffer>(sql`
    select e.index, v.id as "voucherId", ${effectiveDirection("v")} as richtung, exists (
      select 1 from lexoffice_voucher_files f where f.voucher_id = v.id
    ) as "hatDatei"
    from jsonb_to_recordset(${JSON.stringify(eingabe)}::jsonb) as e(index integer, datum date, nummer text)
    join lexoffice_vouchers v on v.source = 'sevdesk' and v.date = e.datum and ${datevVoucherNumberMatches("v", sql`e.nummer`)}
  `);
}

const bildAmTag = ({ guid, datum }: BildVerweis) => `${guid}|${datum}`;

/** Nur eine eindeutige Beziehung zwischen Beleg und DATEV-Bild. Auch bereits bebilderte API-Belege zählen als Treffer. */
export async function sevdeskExportErgaenzung(q: Db | Tx, exp: SevExport, apiYears: readonly number[]) {
  const verweise = bildVerweise(exp, apiYears);
  const bilder: { voucherId: string; verweis: BildVerweis; file: SevExportFile }[] = [];
  const hinweise = new Set<string>();
  if (verweise.length === 0 || !verweise.some(({ guid }) => exp.files.has(guid))) return { bilder, hinweise: [] };

  const jeVerweis = new Map<number, Treffer[]>();
  const jeBeleg = new Map<string, Set<string>>();
  const jeBild = new Map<string, Set<string>>();
  for (const treffer of await apiTreffer(q, verweise)) {
    const verweis = verweise[treffer.index]!;
    const bild = bildAmTag(verweis);
    const matches = jeVerweis.get(treffer.index) ?? [];
    matches.push(treffer);
    jeVerweis.set(treffer.index, matches);
    const guids = jeBeleg.get(treffer.voucherId) ?? new Set<string>();
    guids.add(verweis.guid);
    jeBeleg.set(treffer.voucherId, guids);
    const belege = jeBild.get(bild) ?? new Set<string>();
    belege.add(treffer.voucherId);
    jeBild.set(bild, belege);
  }

  const vorgesehen = new Set<string>();
  for (const [index, verweis] of verweise.entries()) {
    const file = exp.files.get(verweis.guid);
    if (!file) continue;
    const prefix = `Beleg ${verweis.nummer} vom ${verweis.datum}`;
    const matches = jeVerweis.get(index) ?? [];
    const [treffer] = matches;
    if (!treffer) {
      hinweise.add(`${prefix}: Kein passender API-Beleg für das Bild aus dem DATEV-Export.`);
    } else if (
      matches.length > 1 ||
      jeBeleg.get(treffer.voucherId)!.size > 1 ||
      jeBild.get(bildAmTag(verweis))!.size > 1 ||
      exp.ambiguousFiles?.has(verweis.guid)
    ) {
      hinweise.add(`${prefix}: Zuordnung mehrdeutig. Das Bild aus dem DATEV-Export wurde nicht zugeordnet.`);
    } else if (treffer.richtung !== verweis.richtung) {
      hinweise.add(`${prefix}: Die Richtung des DATEV-Belegs stimmt mit dem API-Beleg nicht überein.`);
    } else if (!treffer.hatDatei && !vorgesehen.has(treffer.voucherId)) {
      const typ = sniff(file.bytes);
      if (!typ || (typ.kind !== "pdf" && !typ.mimeType.startsWith("image/"))) {
        hinweise.add(`${prefix}: Die Datei ist leer oder kein unterstütztes Belegbild.`);
        continue;
      }
      vorgesehen.add(treffer.voucherId);
      bilder.push({ voucherId: treffer.voucherId, verweis, file });
    }
  }
  return { bilder, hinweise: [...hinweise] };
}
