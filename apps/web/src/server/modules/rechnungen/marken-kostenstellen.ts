import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { istAnzahlung, kostenNachWechsel, type Kostenvorgabe, OHNE_KOSTENSTELLEN } from "../../../lib/marken-kostenstellen.ts";
import { schema, type Tx } from "../../db/index.ts";
import { markenprofilKostenstellen } from "../stammdaten/index.ts";
import type { DraftInput } from "./draft-schema.ts";
import { InvoiceError } from "./invoice-error.ts";
import type { Invoice } from "./invoices.ts";

/*
 * Kostenstellen des Markenprofils (#245) als Vorgabe eines Rechnungsentwurfs: Sie werden zu dessen KOST1 und KOST2 für neue
 * Positionen (defaultKost1Id, defaultKost2Id), ab da gelten die Regeln aus rechnungs-kostenstellen.ts. So zeigt die
 * Auswertung nach Kostenstellen den Umsatz je Marke, ohne eigene Buchungslogik.
 */

type Rechnungsart = Pick<DraftInput, "variant" | "advanceType">;

const kostenstellenFuer = async (tx: Tx, profil: string | null, art: Rechnungsart) =>
  istAnzahlung(art) ? OHNE_KOSTENSTELLEN : markenprofilKostenstellen(tx, profil);

/** Aktive und archivierte, bis zum Ende der Transaktion gesperrt: So archiviert sie niemand, bevor die Positionen gespeichert sind */
function gesperrteKostenstellen(tx: Tx, { defaultKost1Id, defaultKost2Id }: Kostenvorgabe) {
  const k = schema.costCenters;
  const ids = [defaultKost1Id, defaultKost2Id].filter((id) => id !== null);
  return tx.select({ archivedAt: k.archivedAt }).from(k).where(inArray(k.id, ids)).orderBy(asc(k.id)).for("share");
}

/**
 * Für einen Aufrufer, der vor insertDraft schon schreibt: Erst die Kostenstellen sperren, dann die Audit-Kette. Andersherum
 * warteten er und ein gleichzeitiges Archivieren aufeinander.
 */
export async function markenKostenstellenSperren(tx: Tx, profil: string | null): Promise<void> {
  await gesperrteKostenstellen(tx, await markenprofilKostenstellen(tx, profil));
}

/** Leistungspositionen einer Rechnung mit ihrer Zuordnung, ohne Abzüge */
function zuordnungen(tx: Tx, invoiceId: string) {
  const t = schema.invoiceLines;
  return tx
    .select({ taxRate: t.taxRate, kost1Id: t.kost1Id, kost2Id: t.kost2Id, ownAccountId: t.ownAccountId })
    .from(t)
    .where(and(eq(t.invoiceId, invoiceId), isNull(t.deductionOf)))
    .orderBy(asc(t.position));
}

const ohneAngabe = <T>(id: T | undefined, sonst: T): T => (id === undefined ? sonst : id);

/**
 * Eine Ersatzrechnung muss die Erlöse je Kostenstelle und eigenem Erlöskonto (#1281) der ersetzten behalten (pruefeErsatzKostenstellen). Was keine Angabe
 * hat, bekommt die Zuordnung von dort: jede Position die an gleicher Stelle, eine zusätzliche die der ersten. Das Konto gehört
 * zum Steuersatz: Hat die Position an gleicher Stelle einen anderen, zählt die erste mit demselben.
 */
async function mitKostenstellenDerErsetzten(tx: Tx, input: DraftInput, ersetzt: string): Promise<DraftInput> {
  const { defaultKost1Id, defaultKost2Id } = schema.invoices;
  const [vorgabe] = await tx.select({ defaultKost1Id, defaultKost2Id }).from(schema.invoices).where(eq(schema.invoices.id, ersetzt));
  const alt = await zuordnungen(tx, ersetzt);
  return {
    ...input,
    defaultKost1Id: ohneAngabe(input.defaultKost1Id, vorgabe?.defaultKost1Id ?? null),
    defaultKost2Id: ohneAngabe(input.defaultKost2Id, vorgabe?.defaultKost2Id ?? null),
    lines: input.lines.map((line, i) => {
      const { kost1Id, kost2Id } = alt[i] ?? alt[0] ?? { kost1Id: null, kost2Id: null };
      const gleicherSatz = [alt[i], ...alt].find((position) => position?.taxRate === line.taxRate);
      return {
        ...line,
        kost1Id: ohneAngabe(line.kost1Id, kost1Id),
        kost2Id: ohneAngabe(line.kost2Id, kost2Id),
        ownAccountId: ohneAngabe(line.ownAccountId, gleicherSatz?.ownAccountId ?? null),
      };
    }),
  };
}

/**
 * Neuer Entwurf ohne Angabe zur Kostenstelle, etwa aus Angebot, Vorlage, Zeiteinträgen oder über die API: die seines
 * Markenprofils. Der Editor schickt seine Vorgabe mit, auch „keine“ (null). Storno und Korrektur bringen die Zuordnung ihrer
 * Rechnung mit, eine Ersatzrechnung bekommt die der ersetzten.
 */
export async function mitMarkenKostenstellen(tx: Tx, input: DraftInput, profil: string | null, correctsId?: string | null): Promise<DraftInput> {
  const { defaultKost1Id, defaultKost2Id, replacesInvoiceId } = input;
  if (replacesInvoiceId) return mitKostenstellenDerErsetzten(tx, input, replacesInvoiceId);
  if ((defaultKost1Id !== undefined && defaultKost2Id !== undefined) || correctsId) return input;
  const vorgabe = await kostenstellenFuer(tx, profil, input);
  return {
    ...input,
    defaultKost1Id: ohneAngabe(defaultKost1Id, vorgabe.defaultKost1Id),
    defaultKost2Id: ohneAngabe(defaultKost2Id, vorgabe.defaultKost2Id),
  };
}

/**
 * Ändert die API Kunde und damit Markenprofil oder die Rechnungsart, wechseln die Kostenstellen mit. Der Editor wechselt sie
 * schon beim Wählen und schickt das Ergebnis mit.
 * `bisher` ist der gespeicherte Entwurf, `neuesProfil` das Profil danach. Kommt oder geht der Bezug auf eine ersetzte
 * Rechnung, gehört die bisherige Zuordnung nicht mehr dazu, und der Entwurf bekommt sie wie ein neuer.
 */
export async function kostenstellenNachApiAenderung(
  tx: Tx,
  input: DraftInput,
  bisher: Pick<Invoice, "letterheadProfileId" | "variant" | "advanceType" | "replacesInvoiceId">,
  neuesProfil: string | null,
): Promise<DraftInput> {
  const ersetzt = input.replacesInvoiceId ?? null;
  if (ersetzt !== bisher.replacesInvoiceId) {
    const lines = input.lines.map((line) => ({ ...line, kost1Id: undefined, kost2Id: undefined, ownAccountId: undefined }));
    return mitMarkenKostenstellen(tx, { ...input, defaultKost1Id: undefined, defaultKost2Id: undefined, lines }, neuesProfil);
  }
  if (ersetzt) return mitKostenstellenDerErsetzten(tx, input, ersetzt);
  const rechnung = { defaultKost1Id: input.defaultKost1Id ?? null, defaultKost2Id: input.defaultKost2Id ?? null, lines: input.lines };
  const vorher = await kostenstellenFuer(tx, bisher.letterheadProfileId, bisher);
  return { ...input, ...kostenNachWechsel(rechnung, vorher, await kostenstellenFuer(tx, neuesProfil, input)) };
}

/**
 * Ginge eine Zuordnung verloren, wenn die REST-API die Positionen ersetzt? Sie kennt keine Kostenstellen und eigenen Erlöskonten, die neuen
 * Positionen bekommen die Vorgabe des Entwurfs: Jede andere Zuordnung fiele weg, ebenso eine inzwischen archivierte, denn
 * die belegt neue Positionen nicht mehr vor (positionenMitVorgabe). Die Sperre hält den Stand bis dorthin.
 */
async function hatEigeneZuordnung(tx: Tx, draft: Pick<Invoice, "id" | "defaultKost1Id" | "defaultKost2Id">): Promise<boolean> {
  const lines = await zuordnungen(tx, draft.id);
  if (lines.some((line) => line.ownAccountId || line.kost1Id !== draft.defaultKost1Id || line.kost2Id !== draft.defaultKost2Id)) return true;
  return lines.length > 0 && (await gesperrteKostenstellen(tx, draft)).some(({ archivedAt }) => archivedAt !== null);
}

/** Lehnt neue Positionen der API ab, mit denen eine Zuordnung verloren ginge. Eine Ersatzrechnung bekommt die der ersetzten. */
export async function pruefeApiPositionen(tx: Tx, draft: Invoice, replacesInvoiceId: string | null): Promise<void> {
  if (replacesInvoiceId || draft.replacesInvoiceId || !(await hatEigeneZuordnung(tx, draft))) return;
  throw new InvoiceError("Die REST-API überträgt keine Kostenstellen und eigenen Erlöskonten. Bearbeite die Positionen dieses Entwurfs in Haben.");
}
