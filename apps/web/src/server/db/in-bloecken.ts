export const BLOCK = 5000;

/** Lädt zu vielen Kennungen in Blöcken, einen nach dem anderen: Postgres nimmt je Abfrage höchstens 65.535 Parameter */
export async function inBloecken<T>(ids: readonly string[], lade: (block: string[]) => Promise<T[]>): Promise<T[]> {
  const result: T[] = [];
  // let: Cursor über die Blöcke
  for (let i = 0; i < ids.length; i += BLOCK) result.push(...(await lade(ids.slice(i, i + BLOCK))));
  return result;
}
