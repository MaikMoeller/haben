import { execFile, spawn, type ChildProcess } from "node:child_process";
import { readFile } from "node:fs/promises";

const MESSUNG_MS = 25;
/**
 * So oft in Folge darf der Speicherwert fehlen, rund eine Sekunde. Gezählt statt gestoppt: Steht der App-Prozess selbst
 * eine Weile, ist die Frist danach nicht schon um.
 */
const MAX_MESSUNGEN_OHNE_WERT = 40;

/**
 * Belegter Speicher des Prozesses in Bytes, `null` ohne Wert. Endet ein Prozess, gibt der Kern erst den Speicher frei
 * (`exit_mm`) und meldet ihn später als Zombie (`exit_notify`); dazwischen fehlt VmRSS schon, der Zustand ist aber noch
 * nicht Z: https://github.com/torvalds/linux/blob/v6.8/kernel/exit.c#L858-L891
 */
async function speicher(pid: number | undefined): Promise<number | "beendet" | null> {
  if (pid === undefined) return "beendet";
  try {
    const status = await readFile(`/proc/${pid}/status`, "utf8");
    // Ein beendeter Worker (Zombie) hat keine VmRSS-Zeile mehr: nicht abbrechen, sondern IPC-Antwort/close abwarten
    if (/^State:\s+[XZ]/m.test(status)) return "beendet";
    const kib = /^VmRSS:\s+(\d+) kB$/m.exec(status)?.[1];
    return kib ? Number(kib) * 1024 : null;
  } catch {
    // Auch ENOENT kann bedeuten, dass /proc ganz fehlt (etwa auf macOS). ps und die Lebensprobe unterscheiden das vom Prozessende.
    return new Promise((resolve) => {
      execFile("ps", ["-o", "rss=", "-p", String(pid)], (psError, stdout) => {
        if (psError || !/^\s*\d+\s*$/.test(stdout)) {
          try {
            process.kill(pid, 0);
            resolve(null);
          } catch {
            resolve("beendet");
          }
          return;
        }
        resolve(Number(stdout) * 1024);
      });
    });
  }
}

/** Ein Auftrag je Kindprozess ohne App-Schlüssel, mit eigener Zeit- und Speichergrenze. */
export function dateiProzess<T>(worker: string, auftrag: object, timeoutMs: number, maxMemoryBytes: number): Promise<T | { fehler: string }> {
  type Antwort = T | { fehler: string };
  return new Promise((resolve) => {
    const zustand = { settled: false, ohneWert: 0 };
    const child: ChildProcess = spawn("/bin/sh", ["-c", 'ulimit -c 0 && exec "$@"', "sh", process.execPath, "--no-env-file", worker], {
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      serialization: "json",
      env: { PATH: process.env.PATH ?? "" },
      cwd: "/",
    });
    const finish = (result: Antwort, kill = false) => {
      if (zustand.settled) return;
      zustand.settled = true;
      clearTimeout(timeout);
      clearInterval(memory);
      if (kill) child.kill("SIGKILL");
      resolve(result);
    };
    const timeout = setTimeout(() => finish({ fehler: "Die PDF-Verarbeitung überschritt ihr Zeitlimit." }, true), timeoutMs);
    const memory = setInterval(() => {
      void speicher(child.pid).then((bytesUsed) => {
        if (zustand.settled || bytesUsed === "beendet") return;
        zustand.ohneWert = bytesUsed === null ? zustand.ohneWert + 1 : 0;
        // Ein einzelner fehlender Wert heißt meist, dass der Prozess gerade endet; lebt er ohne Wert weiter, wird er beendet
        if (zustand.ohneWert >= MAX_MESSUNGEN_OHNE_WERT) {
          finish({ fehler: "Der Speicherverbrauch der PDF-Verarbeitung ließ sich nicht begrenzen." }, true);
        } else if (bytesUsed !== null && bytesUsed >= maxMemoryBytes) {
          finish({ fehler: "Die PDF-Verarbeitung überschritt ihr Speicherlimit." }, true);
        }
      });
    }, MESSUNG_MS);
    child.on("message", (message: Antwort) => finish(message));
    child.on("error", () => finish({ fehler: "Der PDF-Verarbeitungsprozess konnte nicht gestartet werden." }));
    child.on("close", () => finish({ fehler: "Der PDF-Verarbeitungsprozess wurde unerwartet beendet." }));
    child.send(auftrag, (error) => {
      if (error) finish({ fehler: "Die PDF-Verarbeitung konnte nicht gestartet werden." }, true);
    });
  });
}
