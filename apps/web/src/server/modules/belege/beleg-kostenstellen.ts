import type { Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { loadCostCenterCodes } from "../kostenstellen/index.ts";
import { istEntnahme, sperreKostenstellen, type Belegposition } from "./positionen.ts";

type Kostenposition = Pick<Belegposition, "category" | "kost1Id" | "kost2Id">;

/** Bereits zugeordnete Kostenstellen bleiben auch nach ihrer Archivierung am Beleg. */
export async function pruefeBelegKostenstellen(
  tx: Tx,
  positionen: readonly Kostenposition[],
  bisher: readonly Pick<Kostenposition, "kost1Id" | "kost2Id">[],
): Promise<void> {
  const zugeordnet = positionen.filter((p) => p.kost1Id || p.kost2Id);
  if (zugeordnet.length === 0) return;
  await sperreKostenstellen(tx, zugeordnet);
  for (const p of zugeordnet) {
    if (istEntnahme(p)) throw new UserError("Eine Privatentnahme erhält keine betriebliche Kostenstelle.");
    if (p.category === "einfuhrumsatzsteuer")
      throw new UserError("Ein reiner Einfuhrumsatzsteuerbescheid erhält keine Kostenstelle. Ordne die Kostenstelle der Ware oder Anlage zu.");
    const previous = {
      kost1Id: bisher.some((alt) => alt.kost1Id === p.kost1Id) ? p.kost1Id : null,
      kost2Id: bisher.some((alt) => alt.kost2Id === p.kost2Id) ? p.kost2Id : null,
    };
    await loadCostCenterCodes(tx, p, { previous });
  }
}
