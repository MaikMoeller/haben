import { mitGeldkontoName, wirtschaftsjahrZu, zeilenFuersJournal, type Cents, type PostingLine } from "@haben/core";
import type { db, Tx } from "../../db/index.ts";
import type { Company } from "../stammdaten/index.ts";
import { loadGeldkontoNamen } from "./geldkonto-namen.ts";
import { accountName } from "./journal.ts";
import type { Posting } from "./ledger-typen.ts";

/** Eine Zeile von „So wird gebucht“ */
export interface VorschauZeile {
  account: string;
  name: string;
  debit: Cents;
  credit: Cents;
}

/**
 * Die Zeilen mit den Konten des Buchungsjahrs, wie post() sie ins Journal schreibt (ohne Zeilen ohne Betrag), an
 * Geldkonten mit dem Namen aus „Bank“ wie im Journal (#3761)
 */
export async function vorschauZeilen(
  executor: Tx | typeof db,
  firma: Company,
  datum: string,
  herkunft: Posting["sourceType"],
  lines: PostingLine[],
): Promise<VorschauZeile[]> {
  // Buchungsjahr wie in ledger.post: das Wirtschaftsjahr des Tages (#2880)
  const jahr = wirtschaftsjahrZu(datum, { beginnMonat: firma.wirtschaftsjahrBeginn }).jahr;
  const namen = (await loadGeldkontoNamen(executor))[firma.kontenrahmen];
  return zeilenFuersJournal(firma.kontenrahmen, { jahr, herkunft, ursprungsjahr: null, zeilen: lines })
    .filter((l) => l.debit !== 0 || l.credit !== 0)
    .map((l) => ({
      account: l.account,
      name: mitGeldkontoName(accountName(firma.kontenrahmen, l.account), namen.get(l.account)),
      debit: l.debit,
      credit: l.credit,
    }));
}
