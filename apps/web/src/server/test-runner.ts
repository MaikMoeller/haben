import { type RunnerTask, type RunnerTestSuite, TestRunner } from "vitest";
import { testDatabaseUrl } from "./test-umgebung.ts";

/*
 * Vitest bricht einen Test im Zeitlimit nicht ab: Er meldet ihn rot und startet den nächsten, während der alte in derselben
 * Datenbank weiterarbeitet. Dort scheiterten dann unbeteiligte Tests an fremden Zeilen, doppelten Schlüsseln und Deadlocks,
 * mit --no-isolate auch in der nächsten Datei (#4669). Der Lauf wartet deshalb, bis der alte Test fertig ist.
 *
 * Eine Klasse, weil Vitest den Runner mit `new` anlegt und der eigene alles Übrige von TestRunner erbt. Ein Hook in
 * test-setup.ts käme zu spät: Er liefe erst nach den afterEach der Testdatei, und die räumen oft die Datenbank auf.
 */
export default class HabenTestRunner extends TestRunner {
  /** Nach Test und beforeEach, vor den afterEach */
  async onTaskFinished(test: RunnerTask): Promise<void> {
    await warteAufNachlauf(test);
  }

  /** Nach den afterEach, die selbst das Limit reißen können */
  override async onAfterRetryTask(...args: Parameters<TestRunner["onAfterRetryTask"]>): Promise<void> {
    await super.onAfterRetryTask(...args);
    await warteAufNachlauf(args[0]);
  }

  /** Nach einem beforeAll, vor den afterAll: Vitest beginnt mit dem zuletzt angehängten */
  override async onBeforeRunSuite(suite: RunnerTestSuite): Promise<void> {
    await super.onBeforeRunSuite(suite);
    // Scheitert eine Datei schon beim Laden, hat sie keine Hooks
    if (suite.result?.state !== "fail") TestRunner.getSuiteHooks(suite).afterAll.push(() => warteAufNachlauf(suite));
  }

  /** Nach den afterAll, die selbst das Limit reißen können */
  override async onAfterRunSuite(suite: RunnerTestSuite): Promise<void> {
    await super.onAfterRunSuite(suite);
    await warteAufNachlauf(suite);
  }
}

/** Fehler je Test, auf deren Nachlauf der Lauf schon gewartet hat */
const abgewartet = new WeakMap<RunnerTask, number>();

async function warteAufNachlauf(task: RunnerTask): Promise<void> {
  const neu = task.result?.errors?.slice(abgewartet.get(task) ?? 0) ?? [];
  if (!testDatabaseUrl || neu.length === 0) return;
  abgewartet.set(task, task.result!.errors!.length);
  // Erst hier laden: Die meisten Testdateien brauchen den Postgres-Treiber nicht
  const { timedOut, waitUntilIdle } = await import("./test-nachlauf.ts");
  if (!timedOut(neu)) return;
  if (!(await waitUntilIdle(testDatabaseUrl)))
    console.warn(`„${task.name}“ arbeitet nach dem Zeitlimit weiter in der Datenbank. Fehler der nächsten Tests können davon kommen.`);
}
