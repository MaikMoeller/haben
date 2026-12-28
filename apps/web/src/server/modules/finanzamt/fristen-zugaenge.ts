import { germanDay } from "@haben/core";
import { isNotNull } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { freigabenBis } from "../bank/index.ts";
import type { Frist } from "./fristen.ts";

/**
 * Fristen der Freigaben, mit denen Haben Umsätze abruft: Zustimmungen bei der Bank über Enable Banking (#4221) und Freigaben der
 * Zahlungsdienstleister, nicht deren kurzlebige Access-Tokens. Sie erscheinen auch in Kalender-Abo und Erinnerungsmail.
 */
export async function zugangsFristen(bis: string): Promise<Frist[]> {
  const { id, name, zugangGueltigBis } = schema.pspConnections;
  const [banken, anbieter] = await Promise.all([
    freigabenBis(bis),
    db.select({ id, name, gueltigBis: zugangGueltigBis }).from(schema.pspConnections).where(isNotNull(zugangGueltigBis)),
  ]);
  const frist = (zugang: { id: string; name: string; tag: string }, anmelden: string): Frist => ({
    id: `zugang-${zugang.id}-${zugang.tag}`,
    art: "zugang",
    datum: zugang.tag,
    titel: `Freigabe für ${zugang.name} erneuern`,
    detail: `Nach Ablauf kann Haben keine Umsätze mehr abrufen. Unter Einstellungen › Bank ${anmelden}.`,
    status: "offen",
    link: "/einstellungen?bereich=bank",
  });
  return [
    ...banken.map((b) => frist({ id: b.id, name: b.bank, tag: b.tag }, "im Menü der Verbindung neu anmelden")),
    ...anbieter
      .map((a) => ({ id: a.id, name: a.name, tag: germanDay(a.gueltigBis!) }))
      .filter((a) => a.tag <= bis)
      .map((a) => frist(a, "erneut beim Anbieter anmelden")),
  ];
}
