import { designWithDefaults } from "@haben/core";
import { eq, sql, type SQL } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";

/*
 * Welche Zeile von letterhead_profiles gilt (#245): Gestaltung, Logo und Briefpapier gehören zu einem Markenprofil. Ohne
 * Angabe gilt das Standardprofil, so wie vor den Markenprofilen.
 */

export class MarkenprofilError extends UserError {}

const profiles = schema.letterheadProfiles;

/**
 * Bedingung für das Profil, das ein Beleg nutzt: das genannte, ohne Angabe das Standardprofil. Gibt es das genannte nicht
 * mehr, etwa weil es gelöscht ist, gilt ebenfalls das Standardprofil; so bekommt eine Mahnung zu einer älteren Rechnung
 * trotzdem einen Briefkopf.
 */
export function profilBedingung(profil: string | null | undefined): SQL {
  if (!profil) return sql`${profiles.isDefault}`;
  return sql`(${profiles.id} = ${profil} or (${profiles.isDefault} and not exists (select 1 from letterhead_profiles where id = ${profil})))`;
}

/** Bedingung zum Schreiben: genau das genannte Profil, ohne Angabe das Standardprofil */
export const genauesProfil = (profil: string | null | undefined): SQL => (profil ? eq(profiles.id, profil) : sql`${profiles.isDefault}`);

/**
 * Profil, in das eine Änderung geht: Das genannte muss es geben. Ohne Angabe das Standardprofil; fehlt es, weil die
 * Gestaltung nie gespeichert wurde, legt es das mit den Vorgaben von heute an, wie das erste Speichern der Gestaltung.
 */
export async function profilZumSchreiben(tx: Db | Tx, profil?: string | null): Promise<string> {
  if (profil) {
    const [row] = await tx.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, profil));
    if (!row) throw new MarkenprofilError("Das Markenprofil gibt es nicht mehr. Bitte die Seite neu laden.");
    return row.id;
  }
  await tx
    .insert(profiles)
    .values({ name: "Standard", isDefault: true, settings: designWithDefaults(null) })
    .onConflictDoNothing();
  const [row] = await tx.select({ id: profiles.id }).from(profiles).where(eq(profiles.isDefault, true));
  if (!row) throw new MarkenprofilError("Es gibt kein Standardprofil. Bitte unter Einstellungen › Beleggestaltung eines als Standard wählen.");
  return row.id;
}
