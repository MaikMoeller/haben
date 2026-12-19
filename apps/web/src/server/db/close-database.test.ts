import net from "node:net";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

// Keine Datenbank nötig: net.connect liefert im Test einen Socket, der nie verbindet
vi.mock("../env.ts", () => ({ env: () => ({ DATABASE_URL: "postgres://haben@127.0.0.1:5432/haben" }) }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// Verwirft das Netz zur Datenbank die Pakete, kommt die TCP-Verbindung eines Versuchs nie zustande. end() kennt dessen
// Socket nicht; erst die Grenze des Aufbaus beendet den Versuch, und bis dahin lebt der Prozess nach SIGTERM weiter.
// Podman und Docker schicken nach zehn Sekunden SIGKILL (#3438).
describe("closeDatabase", () => {
  it("beendet in seiner Frist auch einen Versuch, dessen TCP-Verbindung nicht zustande kommt", async () => {
    // Vor dem Import: postgres.js übernimmt setTimeout beim Anlegen des Pools
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const hanging: net.Socket[] = [];
    const connecting = new Promise<void>((resolve) => {
      // postgres.js baut seine Verbindungen mit net.connect auf; ein Socket ohne Ziel verbindet nie und meldet keinen Fehler
      vi.spyOn(net, "connect").mockImplementation((() => {
        const socket = new net.Socket();
        hanging.push(socket);
        resolve();
        return socket;
      }) as typeof net.connect);
    });
    const { db, closeDatabase } = await import("./index.ts");
    const query = db.execute(sql`select 1`).catch((error: unknown) => error);
    await connecting;

    // Gesehen in dem Moment, in dem closeDatabase() fertig ist: Später zerstörte postgres.js den Socket ohnehin, auch
    // wenn closeDatabase() kürzer wartete als die Grenze des Aufbaus
    const destroyedWhenClosed = closeDatabase().then(() => hanging.every((socket) => socket.destroyed));
    // Die Frist von closeDatabase(), mit der end() laufende Abfragen abbricht
    await vi.advanceTimersByTimeAsync(5_000);

    expect(hanging.length).toBeGreaterThan(0);
    expect(await destroyedWhenClosed).toBe(true);
    expect(await query).toBeInstanceOf(Error);
  });
});
