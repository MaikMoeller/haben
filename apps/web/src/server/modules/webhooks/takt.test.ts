import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.useRealTimers();
});

it("startet keinen neuen Takt, solange der vorige läuft (langsame Datenbank, erster Abgleich)", async () => {
  vi.useFakeTimers();
  // Die Datenbank prüft die Umgebung beim Import; verbunden wird erst bei einer Abfrage (wie in csrf.test.ts)
  Object.assign(process.env, {
    DATABASE_URL: "postgres://localhost/haben",
    BETTER_AUTH_SECRET: "x".repeat(32),
    BETTER_AUTH_URL: "https://haben.example.de",
    HABEN_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
  });
  delete (globalThis as { __habenWebhooks?: boolean }).__habenWebhooks;
  const { zustellerStarten } = await import("./zustellen.ts");
  let abgleiche = 0;
  // Der Abgleich endet in diesem Test nie
  zustellerStarten(() => {
    abgleiche++;
    return new Promise(() => {});
  });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(abgleiche).toBe(1);
});
