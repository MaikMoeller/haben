import { expect, it, vi } from "vitest";

const jobs = vi.hoisted(() => ({
  startScheduler: vi.fn(),
  catchUpSevdeskContactNotes: vi.fn(async () => undefined),
  catchUpSevdeskContactTags: vi.fn(async () => undefined),
  resumeExtractionQueue: vi.fn(async () => undefined),
  startExtractionRetries: vi.fn(),
  verwaisteAbschliessen: vi.fn(async () => undefined),
  removeOrphanWorkspaces: vi.fn(async () => []),
}));
const config = vi.hoisted(() => ({ HABEN_READONLY: false }));
vi.mock("../env.ts", () => ({ env: () => config }));
vi.mock("../scheduler.ts", () => jobs);
vi.mock("../modules/archiv/index.ts", () => jobs);
vi.mock("../modules/belege/index.ts", () => jobs);
vi.mock("../modules/elster/index.ts", () => jobs);
vi.mock("../modules/stammdaten/index.ts", () => jobs);

it.each([true, false])("HABEN_READONLY=%s steuert Zeitplan, Warteschlangen und Aufräumen beim Start (#947)", async (gesperrt) => {
  vi.clearAllMocks();
  config.HABEN_READONLY = gesperrt;
  for (const plugin of [await import("./scheduler.ts"), await import("./layouts.ts")]) {
    (plugin.default as () => void)();
  }
  for (const [name, job] of Object.entries(jobs)) expect(job, name).toHaveBeenCalledTimes(gesperrt ? 0 : 1);
});
