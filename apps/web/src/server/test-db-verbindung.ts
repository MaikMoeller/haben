import { expect } from "vitest";

/** Ergebnis von `vorgang`, während neun der zehn Verbindungen des Pools belegt sind; „haengt“, wenn er auf eine zweite wartet */
export async function mitEinerVerbindung<T>(vorgang: () => Promise<T>): Promise<T | "haengt"> {
  const { db } = await import("./db/index.ts");
  let freigeben!: () => void;
  const freigabe = new Promise<void>((r) => (freigeben = r));
  let belegt = 0;
  const halter = Array.from({ length: 9 }, () =>
    db.transaction(async (tx) => {
      await tx.execute("select 1");
      belegt++;
      await freigabe;
    }),
  );
  try {
    await expect.poll(() => belegt).toBe(9);
    return await Promise.race([vorgang(), new Promise<"haengt">((r) => setTimeout(() => r("haengt"), 10_000))]);
  } finally {
    freigeben();
    await Promise.all(halter);
  }
}
