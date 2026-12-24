type Stelle = { id: string; code: string; name: string; archivedAt: string | Date | null };

/**
 * Die Wahl für die Rückfragen vor dem Übernehmen (#3806), je „PV_1 Photovoltaik“: Die Standardkennungen der Sphären sind bloße
 * Ziffern. Ohne Wahl „ohne Kostenstelle“, weil sie sich danach nicht ändern lässt; leer, wenn es keine zu wählen gibt.
 */
export function kostenstellenAngaben(
  kostenstellen: readonly Stelle[],
  { kost1Id, kost2Id }: { kost1Id?: string | null | undefined; kost2Id?: string | null | undefined },
): string[] {
  const gewaehlt = [kost1Id, kost2Id].flatMap((id) => kostenstellen.filter((k) => k.id === id).map((k) => `${k.code} ${k.name}`));
  if (gewaehlt.length > 0) return gewaehlt;
  return kostenstellen.some((k) => !k.archivedAt) ? ["ohne Kostenstelle"] : [];
}
