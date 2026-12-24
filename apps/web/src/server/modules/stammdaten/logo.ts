import { UserError } from "../../errors.ts";
import { MAX_LOGO_BYTES } from "@haben/core";
import { logoFormat, type Logo } from "@haben/dokumente";
import { eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { genauesProfil, profilBedingung, profilZumSchreiben } from "./markenprofil-zeile.ts";

/** Logo für den Briefkopf von Rechnungen, Angeboten und Mahnungen, je Markenprofil (#245) */

export class LogoError extends UserError {}

export { MAX_LOGO_BYTES };

const profiles = schema.letterheadProfiles;

export async function loadLogo(q: Db | Tx = db, profil?: string | null): Promise<Logo | undefined> {
  const [row] = await q.select({ logo: profiles.logo, format: profiles.logoFormat }).from(profiles).where(profilBedingung(profil));
  return row?.logo && row.format ? { data: new Uint8Array(row.logo), format: row.format } : undefined;
}

/** Format und Prüfsumme des Logos eines Profils (#245); ohne Angabe das des Standardprofils, das auch die Navigation zeigt */
export async function logoInfo(profil?: string | null): Promise<{ format: "png" | "jpg"; sha256: string } | null> {
  const [row] = await db.select({ format: profiles.logoFormat, sha256: profiles.logoSha256 }).from(profiles).where(profilBedingung(profil));
  return row?.format && row.sha256 ? { format: row.format, sha256: row.sha256 } : null;
}

export async function saveLogo(actor: string, data: Uint8Array, profil?: string | null): Promise<void> {
  await withActor(actor, (tx) => putLogo(tx, data, profil));
}

/** saveLogo in der Transaktion des Aufrufers */
export async function putLogo(tx: Tx, data: Uint8Array, profil?: string | null): Promise<void> {
  if (data.length === 0) throw new LogoError("Die Datei ist leer.");
  if (data.length > MAX_LOGO_BYTES) throw new LogoError("Das Logo darf höchstens 1 MB groß sein.");
  const format = logoFormat(data);
  if (!format) throw new LogoError("Als Logo gehen PNG und JPEG.");
  const id = await profilZumSchreiben(tx, profil);
  await tx
    .update(profiles)
    .set({ logo: Buffer.from(data), logoFormat: format, logoSha256: createHash("sha256").update(data).digest("hex"), updatedAt: new Date() })
    .where(eq(profiles.id, id));
}

export async function removeLogo(actor: string, profil?: string | null): Promise<void> {
  await withActor(actor, (tx) =>
    tx.update(profiles).set({ logo: null, logoFormat: null, logoSha256: null, updatedAt: new Date() }).where(genauesProfil(profil)),
  );
}
