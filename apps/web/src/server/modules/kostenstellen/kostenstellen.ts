import { sphaerenAktiv, sphaerenKennungProblem, type SphaerenZuordnung } from "@haben/core";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { loadCompany } from "../stammdaten/index.ts";

export const COST_CENTER_DIMENSIONS = ["kost1", "kost2"] as const;
export type CostCenterDimension = (typeof COST_CENTER_DIMENSIONS)[number];
export class CostCenterError extends UserError {}

export interface CostCenter {
  id: string;
  dimension: CostCenterDimension;
  code: string;
  name: string;
  /** Sphäre einer steuerbegünstigten Körperschaft (#497), nur an KOST1; fest ab dem Anlegen */
  sphaere: SphaerenZuordnung | null;
  archivedAt: Date | null;
}

export interface CostCenterAssignment {
  kost1Id?: string | null;
  kost2Id?: string | null;
}

export interface CostCenterCodes {
  kost1: string | null;
  kost2: string | null;
}

const t = schema.costCenters;
const columns = { id: t.id, dimension: t.dimension, code: t.code, name: t.name, sphaere: t.sphaere, archivedAt: t.archivedAt };

export function listCostCenters(q: Db | Tx = db): Promise<CostCenter[]> {
  return q.select(columns).from(t).orderBy(sql`${t.archivedAt} is not null`, asc(t.dimension), asc(t.code));
}

function costCenterName(value: string): string {
  const name = value.trim();
  if (!name || [...name].length > 80) throw new CostCenterError("Der Name der Kostenstelle braucht 1 bis 80 Zeichen.", { felder: ["name"] });
  return name;
}

/** Eine Sphäre nur an KOST1, mit der Kennung der Sphäre und wenn die Firma Sphären erfasst (#497) */
async function checkSphaere(tx: Tx, dimension: CostCenterDimension, code: string, sphaere: SphaerenZuordnung | null): Promise<void> {
  if (sphaere === null) return;
  if (dimension !== "kost1") throw new CostCenterError("Eine Sphäre gibt es nur an KOST1.", { felder: ["sphaere"] });
  const problem = sphaerenKennungProblem(code, sphaere);
  if (problem) throw new CostCenterError(problem, { felder: ["code"] });
  if (!sphaerenAktiv(await loadCompany(tx))) throw new CostCenterError("Sphären sind für diese Firma nicht eingeschaltet.", { felder: ["sphaere"] });
}

export async function createCostCenter(
  actor: string,
  {
    dimension,
    code: requestedCode,
    name: requestedName,
    sphaere = null,
  }: { dimension: CostCenterDimension; code: string; name: string; sphaere?: SphaerenZuordnung | null },
): Promise<string> {
  const code = requestedCode.trim();
  // DATEV-Buchungsstapel: KOST1/KOST2, bis zu 36 Zeichen (Buchstaben, Ziffern, Unterstriche und Leerzeichen).
  if (!/^[A-Za-z0-9_][A-Za-z0-9_ ]{0,35}$/.test(code))
    throw new CostCenterError("Die Kennung braucht 1 bis 36 Zeichen aus A–Z, 0–9, Unterstrichen oder Leerzeichen.", { felder: ["code"] });
  const name = costCenterName(requestedName);
  return withActor(actor, async (tx) => {
    await checkSphaere(tx, dimension, code, sphaere);
    const [created] = await tx
      .insert(t)
      .values({ dimension, code, name, sphaere, createdBy: actor })
      .onConflictDoNothing({ target: [t.dimension, t.code] })
      .returning({ id: t.id });
    if (!created) throw new CostCenterError(`Die Kennung „${code}“ gibt es in ${dimension.toUpperCase()} schon.`, { felder: ["code"] });
    return created.id;
  });
}

export async function renameCostCenter(actor: string, id: string, requestedName: string): Promise<void> {
  const name = costCenterName(requestedName);
  await withActor(actor, async (tx) => {
    const [current] = await tx.select({ name: t.name }).from(t).where(eq(t.id, id)).for("update");
    if (!current) throw new CostCenterError("Kostenstelle nicht gefunden.");
    if (current.name === name) return;
    await tx.update(t).set({ name, updatedAt: sql`now()` }).where(eq(t.id, id));
  });
}

export async function setCostCenterArchived(actor: string, id: string, archived: boolean): Promise<void> {
  await withActor(actor, async (tx) => {
    const [current] = await tx.select({ archivedAt: t.archivedAt }).from(t).where(eq(t.id, id)).for("update");
    if (!current) throw new CostCenterError("Kostenstelle nicht gefunden.");
    if ((current.archivedAt !== null) === archived) return;
    await tx
      .update(t)
      .set({ archivedAt: archived ? sql`now()` : null, updatedAt: sql`now()` })
      .where(eq(t.id, id));
  });
}

/** Ist-Zuordnungen bleiben auflösbar. Bei einem neuen Bezug darf eine Kostenstelle nicht archiviert sein. */
export async function loadCostCenterCodes(
  q: Db | Tx,
  { kost1Id, kost2Id }: CostCenterAssignment,
  {
    allowArchived = false,
    previous,
    sperren = true,
  }: {
    allowArchived?: boolean;
    previous?: CostCenterAssignment;
    /** false: nur lesen, etwa für die Vorschau „So wird gebucht“ in einer Transaktion ohne Schreibrecht (#1975) */
    sperren?: boolean;
  } = {},
): Promise<CostCenterCodes> {
  const codes: CostCenterCodes = { kost1: null, kost2: null };
  const ids = [kost1Id, kost2Id].filter((id): id is string => id != null);
  if (ids.length === 0) return codes;
  const auswahl = q.select(columns).from(t).where(inArray(t.id, ids)).orderBy(asc(t.id));
  const rows = sperren ? await auswahl.for("share") : await auswahl;
  const assignments = { kost1: kost1Id, kost2: kost2Id };
  for (const dimension of COST_CENTER_DIMENSIONS) {
    const id = assignments[dimension];
    if (!id) continue;
    const center = rows.find((row) => row.id === id);
    if (!center) throw new CostCenterError("Kostenstelle nicht gefunden.");
    if (center.dimension !== dimension) throw new CostCenterError(`Die Kostenstelle gehört zu ${center.dimension.toUpperCase()}.`);
    if (center.archivedAt !== null && !allowArchived && previous?.[`${dimension}Id`] !== id)
      throw new CostCenterError(`Die Kostenstelle „${center.code}“ ist archiviert.`);
    codes[dimension] = center.code;
  }
  return codes;
}
