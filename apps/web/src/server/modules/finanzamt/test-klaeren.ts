export const NACHWEIS = "Telefonat mit dem Finanzamt am 23.12.2026";

/** Klärt wie die Server-Funktion, mit allen Abgabearten */
export async function klaeren(id: string, ergebnis: "angekommen" | "nicht-angekommen", nachweis = NACHWEIS): Promise<string | null> {
  const { klaereAbgabe } = await import("./index.ts");
  return klaereAbgabe("test-user", { id, ergebnis, nachweis });
}
