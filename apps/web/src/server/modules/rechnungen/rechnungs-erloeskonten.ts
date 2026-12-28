import { ERTRAG_ELTERN, ertragElternDerRechnung } from "@haben/core";
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { istAnzahlung } from "../../../lib/marken-kostenstellen.ts";
import { schema, type Tx } from "../../db/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import type { DraftInput, LineInput } from "./draft-schema.ts";
import { InvoiceError } from "./invoice-error.ts";

/* Eigene Erlöskonten an den Positionen eines Rechnungsentwurfs (#1281) */

const zeilen = schema.invoiceLines;
const konten = schema.ownAccounts;

const gewaehlte = (lines: readonly LineInput[]) => [...new Set(lines.flatMap(({ ownAccountId }) => ownAccountId ?? []))];

/** Die Konten zur Auswahl: im Kontenrahmen der Firma und nicht archiviert */
async function waehlbar(tx: Tx, ids: string[]): Promise<Set<string>> {
  const { kontenrahmen } = await loadCompany(tx);
  const aktiv = await tx
    .select({ id: konten.id })
    .from(konten)
    .where(and(inArray(konten.id, ids), eq(konten.kontenrahmen, kontenrahmen), isNull(konten.archivedAt)));
  return new Set(aktiv.map(({ id }) => id));
}

/**
 * Das Elternkonto muss das sein, auf das die Position ohne eigenes Konto bucht: So bleiben Steuer und Kennzahl gleich. Ein Konto,
 * das `bisherigeRechnung` schon hat, bleibt auch nach dem Archivieren oder einem Wechsel des Kontenrahmens.
 */
export async function pruefeErloeskonten(tx: Tx, input: DraftInput, lines: readonly LineInput[], bisherigeRechnung: string | null): Promise<void> {
  const ids = gewaehlte(lines);
  if (!ids.length) return;
  if (istAnzahlung(input)) throw new InvoiceError("Eigene Erlöskonten für eine Anzahlung wählst du an den Leistungspositionen der Schlussrechnung.");
  if (input.taxDetails?.assetDisposal)
    throw new InvoiceError("Ein Verkauf aus dem Anlagevermögen bucht auf die Konten der Anlage, nicht auf ein eigenes Erlöskonto.");
  const gefunden = new Map((await tx.select().from(konten).where(inArray(konten.id, ids))).map((k) => [k.id, k]));
  const aktiv = await waehlbar(tx, ids);
  const bisher = bisherigeRechnung
    ? await tx
        .select({ id: zeilen.ownAccountId })
        .from(zeilen)
        .where(and(eq(zeilen.invoiceId, bisherigeRechnung), isNotNull(zeilen.ownAccountId)))
    : [];
  lines.forEach(({ ownAccountId, taxRate, kaution }, i) => {
    if (!ownAccountId) return;
    if (kaution) throw new InvoiceError(`Position ${i + 1}: Eine Kaution bucht auf „Erhaltene Kautionen“, nicht auf ein eigenes Erlöskonto.`);
    const konto = gefunden.get(ownAccountId);
    if (!konto) throw new InvoiceError(`Position ${i + 1}: Das eigene Erlöskonto gibt es nicht mehr.`);
    const eltern = ertragElternDerRechnung(input.taxTreatment ?? "regulaer", taxRate);
    if (konto.parentCategory !== eltern) {
      const erwartet = eltern
        ? `Hier passt nur ein Konto unter „${ERTRAG_ELTERN[eltern].label}“.`
        : "Für diese Steuerbehandlung gibt es keine eigenen Erlöskonten.";
      throw new InvoiceError(`Position ${i + 1}: Das Konto ${konto.account} passt nicht zur Umsatzsteuer der Position. ${erwartet}`);
    }
    if (!aktiv.has(ownAccountId) && !bisher.some(({ id }) => id === ownAccountId)) {
      throw new InvoiceError(`Position ${i + 1}: Das Konto ${konto.account} ist archiviert oder gehört zu einem anderen Kontenrahmen.`);
    }
  });
}

/** Eine Kopie ist eine neue Rechnung: Was dort nicht mehr zur Auswahl steht, fällt auf das eingebaute Konto zurück */
export async function ohneAlteErloeskonten(tx: Tx, lines: LineInput[]): Promise<void> {
  const ids = gewaehlte(lines);
  if (!ids.length) return;
  const aktiv = await waehlbar(tx, ids);
  for (const line of lines) if (line.ownAccountId && !aktiv.has(line.ownAccountId)) line.ownAccountId = null;
}
