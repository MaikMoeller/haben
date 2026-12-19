import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MODE, MODE_KEY, MODES, readMode, readTheme, THEME_KEY, THEME_SCRIPT, previewTheme } from "./theme.ts";

/** Führt das Inline-Skript mit nachgebautem window aus und liefert data-theme und data-mode */
function run(theme: string | null, mode: string | null = null, dark = false, vorgaben: Record<string, string> = {}): { theme?: string; mode?: string } {
  const dataset = { ...vorgaben };
  const window = {
    matchMedia: () => ({ matches: dark, addEventListener: () => {} }),
  } as Record<string, unknown>;
  const stored: Record<string, string | null> = { [THEME_KEY]: theme, [MODE_KEY]: mode };
  const localStorage = { getItem: (key: string) => stored[key] ?? null };
  new Function("window", "document", "localStorage", THEME_SCRIPT)(window, { documentElement: { dataset } }, localStorage);
  return { theme: dataset.theme, mode: dataset.mode };
}

describe("THEME_SCRIPT", () => {
  it.each(["wald", "ozean", "pflaume", "graphit"])("setzt die feste Basis %s und den gewählten Modus vor dem ersten Zeichnen", (basis) => {
    expect(run("pflaume", null, false, { basis, vorgabe: "dunkel" })).toEqual({ theme: basis, mode: "dark" });
    expect(run("ozean", "hell", true, { basis, vorgabe: "dunkel" })).toEqual({ theme: basis, mode: "light" });
    expect(run(null, "system", true, { basis, vorgabe: "hell" })).toEqual({ theme: basis, mode: "dark" });
    expect(run("nacht", null, false, { basis, vorgabe: "hell" })).toEqual({ theme: basis, mode: "dark" });
  });

  it("lässt bei reiner Modus-Vorgabe die eigene Farbwahl gelten", () => {
    expect(run("ozean", null, true, { vorgabe: "hell" })).toEqual({ theme: "ozean", mode: "light" });
  });

  it("nimmt Farbe und Modus getrennt", () => {
    expect(run("ozean")).toEqual({ theme: "ozean", mode: "light" });
    expect(run("pflaume", "dunkel")).toEqual({ theme: "pflaume", mode: "dark" });
    expect(run("graphit", "hell", true)).toEqual({ theme: "graphit", mode: "light" });
  });

  it("fällt ohne oder mit unbekannter Wahl auf Wald zurück und folgt dann dem Gerät (System)", () => {
    expect(run(null)).toEqual({ theme: "wald", mode: "light" });
    expect(run(null, null, true)).toEqual({ theme: "wald", mode: "dark" });
    expect(run("<script>", "<script>", true)).toEqual({ theme: "wald", mode: "dark" });
  });

  it("lässt einen gespeicherten Modus bestehen, auch „Hell“ auf einem dunklen Gerät", () => {
    expect(run("wald", "hell", true)).toEqual({ theme: "wald", mode: "light" });
    expect(run("ozean", "dunkel", false)).toEqual({ theme: "ozean", mode: "dark" });
  });

  it("folgt bei System der Einstellung des Geräts", () => {
    expect(run("ozean", "system", false)).toEqual({ theme: "ozean", mode: "light" });
    expect(run("ozean", "system", true)).toEqual({ theme: "ozean", mode: "dark" });
  });

  it("übernimmt die früheren Themes Nacht, Tiefsee und Automatisch", () => {
    expect(run("nacht")).toEqual({ theme: "wald", mode: "dark" });
    expect(run("tiefsee")).toEqual({ theme: "ozean", mode: "dark" });
    expect(run("auto", null, true)).toEqual({ theme: "wald", mode: "dark" });
    expect(run("auto", null, false)).toEqual({ theme: "wald", mode: "light" });
  });

  it("lässt einen gespeicherten Modus vor dem früheren Theme gelten", () => {
    expect(run("nacht", "hell")).toEqual({ theme: "wald", mode: "light" });
  });
});

describe("Standard und gespeicherte Wahl", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubStorage(values: Record<string, string>) {
    vi.stubGlobal("localStorage", { getItem: (key: string) => values[key] ?? null });
  }

  async function wahl(dataset: Record<string, string>, storage: Record<string, string>) {
    vi.resetModules();
    vi.stubGlobal("document", { documentElement: { dataset } });
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage[key] ?? null,
      setItem: (key: string, value: string) => {
        storage[key] = value;
      },
    });
    return import("./theme.ts");
  }

  it("speichert ohne Vorgabe beim Farbwechsel wie bisher den Standardmodus", async () => {
    const storage = {};
    const theme = await wahl({}, storage);
    theme.saveTheme("ozean");
    expect(storage).toEqual({ [THEME_KEY]: "ozean", [MODE_KEY]: "system" });
  });

  it("macht beim Farbwechsel die Modus-Vorgabe nicht zur persönlichen Wahl", async () => {
    const dataset = { vorgabe: "dunkel" };
    const storage = {};
    const theme = await wahl(dataset, storage);
    theme.saveTheme("ozean");
    expect(storage).toEqual({ [THEME_KEY]: "ozean" });
    expect(theme.readMode()).toBe("dunkel");
    dataset.vorgabe = "hell";
    expect(theme.readMode()).toBe("hell");
  });

  it("behält beim Farbwechsel den früheren und den ausdrücklich gewählten Modus", async () => {
    const storage = { [THEME_KEY]: "nacht" };
    const theme = await wahl({ vorgabe: "hell" }, storage);
    theme.saveTheme("ozean");
    expect(storage).toEqual({ [THEME_KEY]: "ozean", [MODE_KEY]: "dunkel" });
    theme.saveMode("system");
    theme.saveTheme("graphit");
    expect(storage).toEqual({ [THEME_KEY]: "graphit", [MODE_KEY]: "system" });
  });

  it("behält die feste Basis beim Probieren und überschreibt die persönliche Farbe beim Speichern nicht", async () => {
    const dataset = { basis: "graphit", vorgabe: "dunkel" };
    const storage = { [THEME_KEY]: "ozean" };
    const theme = await wahl(dataset, storage);
    expect(theme.readTheme()).toBe("graphit");
    expect(theme.readMode()).toBe("dunkel");
    theme.previewTheme({ theme: "wald", mode: "hell" });
    expect(dataset).toMatchObject({ theme: "graphit", mode: "light" });
    theme.previewTheme(null);
    theme.saveMode("hell");
    expect(storage).toEqual({ [THEME_KEY]: "ozean", [MODE_KEY]: "hell" });
    expect(theme.readMode()).toBe("hell");
  });

  it("nimmt ohne gespeicherten Modus „System“, und System steht in der Auswahl oben", () => {
    stubStorage({});
    expect(DEFAULT_MODE).toBe("system");
    expect(readMode()).toBe("system");
    expect(readTheme()).toBe("wald");
    expect(MODES.map((m) => m.id)).toEqual(["system", "hell", "dunkel"]);
  });

  it("behält den gespeicherten Modus bestehender Nutzer, auch „Hell“", () => {
    stubStorage({ [MODE_KEY]: "hell" });
    expect(readMode()).toBe("hell");
    stubStorage({ [THEME_KEY]: "nacht" });
    expect(readMode()).toBe("dunkel");
  });
});

describe("previewTheme", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("zeigt Farbe und Modus, ohne sie zu speichern, und mit null wieder die gespeicherte Wahl", () => {
    const dataset: Record<string, string> = {};
    const setItem = vi.fn();
    const apply = vi.fn(() => {
      dataset.theme = "wald";
      dataset.mode = "light";
    });
    vi.stubGlobal("document", { documentElement: { dataset } });
    vi.stubGlobal("localStorage", { getItem: () => null, setItem });
    vi.stubGlobal("window", { __habenTheme: apply, matchMedia: () => ({ matches: true }) });
    previewTheme({ theme: "pflaume", mode: "dunkel" });
    expect(dataset).toEqual({ theme: "pflaume", mode: "dark" });
    // „System“ zur Probe folgt dem Gerät, hier dunkel
    previewTheme({ theme: "ozean", mode: "system" });
    expect(dataset).toEqual({ theme: "ozean", mode: "dark" });
    previewTheme(null);
    expect(apply).toHaveBeenCalledOnce();
    expect(dataset).toEqual({ theme: "wald", mode: "light" });
    expect(setItem).not.toHaveBeenCalled();
  });
});

describe("blockierter Speicher (privater Modus)", () => {
  afterEach(() => vi.unstubAllGlobals());

  // Eine nicht gespeicherte Wahl lebt im Modul; jeder Fall beginnt mit einem frischen
  async function fresh() {
    vi.resetModules();
    return import("./theme.ts");
  }

  /** Speicher, der schreibt nicht (voll) oder gar nicht (gesperrt, Chrome „Alle Cookies blockieren“, Befund tdd-review) */
  function withoutStorage(readThrows: boolean) {
    const dataset: Record<string, string> = {};
    const throws = () => {
      throw new DOMException("The operation is insecure.", "SecurityError");
    };
    vi.stubGlobal("document", { documentElement: { dataset } });
    vi.stubGlobal("localStorage", { getItem: readThrows ? throws : () => null, setItem: throws });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    return dataset;
  }

  it("behält die Wahl bis zum Neuladen, auch nach dem Ende einer Probe (Befund Codex)", async () => {
    const theme = await fresh();
    const dataset = withoutStorage(false);
    theme.saveTheme("ozean");
    theme.saveMode("dunkel");
    expect(theme.readTheme()).toBe("ozean");
    expect(theme.readMode()).toBe("dunkel");
    theme.previewTheme({ theme: "pflaume", mode: "hell" });
    theme.previewTheme(null);
    expect(dataset).toEqual({ theme: "ozean", mode: "dark" });
  });

  it("behält die gewählte Farbe, wenn danach der Modus gewählt wird", async () => {
    const theme = await fresh();
    const dataset = withoutStorage(true);
    theme.saveTheme("pflaume");
    expect(dataset).toEqual({ theme: "pflaume", mode: "light" });
    theme.saveMode("dunkel");
    expect(dataset).toEqual({ theme: "pflaume", mode: "dark" });
  });

  it("zeigt im Feld die Wahl, die die Seite zeigt", async () => {
    const theme = await fresh();
    withoutStorage(true);
    theme.saveTheme("ozean");
    // Das Feld „Darstellung“ liest readTheme und readMode (useSyncExternalStore in ThemePicker.tsx)
    expect(theme.readTheme()).toBe("ozean");
    theme.saveMode("dunkel");
    expect(theme.readMode()).toBe("dunkel");
  });
});

describe("Probe und flüchtige Wahl über Gerätewechsel und andere Tabs (Befunde Codex)", () => {
  afterEach(() => vi.unstubAllGlobals());

  async function fresh() {
    vi.resetModules();
    return import("./theme.ts");
  }

  /** Fenster mit Ereignissen in der Reihenfolge der Anmeldung; das Skript im <head> meldet sich zuerst an */
  function fakeWindow(stored: Record<string, string | null>, writeThrows = false) {
    const dataset: Record<string, string> = {};
    const storage: (() => void)[] = [];
    const device: (() => void)[] = [];
    const headScript = () => {
      dataset.theme = stored["haben-theme"] ?? "wald";
      dataset.mode = stored["haben-modus"] === "dunkel" ? "dark" : "light";
    };
    device.push(headScript);
    vi.stubGlobal("document", { documentElement: { dataset } });
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored[key] ?? null,
      setItem: (key: string, value: string) => {
        if (writeThrows) throw new DOMException("voll", "QuotaExceededError");
        stored[key] = value;
      },
    });
    vi.stubGlobal("window", {
      __habenTheme: headScript,
      matchMedia: () => ({ matches: false, addEventListener: (_: string, f: () => void) => device.push(f), removeEventListener: () => {} }),
      addEventListener: (type: string, f: () => void) => type === "storage" && storage.push(f),
      removeEventListener: (type: string, f: () => void) => type === "storage" && storage.splice(storage.indexOf(f), 1),
    });
    const notify = (list: ((e?: unknown) => void)[], event?: unknown) => {
      for (const f of [...list]) f(event);
    };
    return { dataset, storage: () => notify(storage, { key: "haben-modus" }), device: () => notify(device) };
  }

  it("ein anderer Tab ändert den Modus: die Probe bleibt, auch mit zwei Feldern (eingeklappte Leiste)", async () => {
    const theme = await fresh();
    const f = fakeWindow({ "haben-theme": "wald", "haben-modus": "hell" });
    theme.subscribeTheme(() => {});
    theme.previewTheme({ theme: "ozean", mode: "hell" });
    theme.subscribeTheme(() => {});
    f.storage();
    expect(f.dataset.theme).toBe("ozean");
  });

  // Befund Codex Runde 3: Die Probe hielt beide Werte, die ungeprobte Spalte blieb nach einem anderen Tab alt
  it("ein anderer Tab ändert den Modus, während die Farbe probt: die Seite zeigt Probe und neuen Modus", async () => {
    const theme = await fresh();
    const stored: Record<string, string | null> = { "haben-theme": "wald", "haben-modus": "hell" };
    const f = fakeWindow(stored);
    // Über die Steuerung der Auswahl, die nur die geprobte Spalte meldet (ThemePickerControls.ts)
    const { showPreview } = await import("../components/ThemePickerControls.ts");
    theme.subscribeTheme(() => {});
    showPreview({ theme: "ozean", mode: null });
    stored["haben-modus"] = "dunkel";
    f.storage();
    expect(f.dataset).toEqual({ theme: "ozean", mode: "dark" });
  });

  // tdd-review Runde 3, Gegenprobe: Meldet sich ein Feld ab (eingeklappte Leiste schließt), hört das andere weiter
  it("ein Feld meldet sich ab: das andere erfährt weiter von einem anderen Tab", async () => {
    const theme = await fresh();
    const stored: Record<string, string | null> = { "haben-theme": "wald", "haben-modus": "hell" };
    const f = fakeWindow(stored);
    const stays = vi.fn();
    theme.subscribeTheme(stays);
    const unsubscribe = theme.subscribeTheme(() => {});
    unsubscribe();
    stored["haben-theme"] = "ozean";
    f.storage();
    expect(stays).toHaveBeenCalledTimes(1);
    expect(f.dataset.theme).toBe("ozean");
  });

  // tdd-review Runde 3, Gegenprobe: Ohne Speicher liegt die Probe über der flüchtigen Wahl, nicht darunter
  it("ohne Speicher zeigt die Probe ihre Farbe über der flüchtigen Wahl", async () => {
    const theme = await fresh();
    const f = fakeWindow({}, true);
    theme.saveTheme("ozean");
    theme.saveMode("dunkel");
    theme.previewTheme({ theme: "pflaume", mode: "hell" });
    expect(f.dataset).toEqual({ theme: "pflaume", mode: "light" });
    theme.previewTheme(null);
    expect(f.dataset).toEqual({ theme: "ozean", mode: "dark" });
  });

  it("das Gerät wechselt: die Probe bleibt", async () => {
    const theme = await fresh();
    const f = fakeWindow({ "haben-theme": "wald", "haben-modus": "system" });
    theme.previewTheme({ theme: "pflaume", mode: "hell" });
    f.device();
    expect(f.dataset).toEqual({ theme: "pflaume", mode: "light" });
  });

  it("das Gerät wechselt ohne Speicher: die flüchtige Wahl bleibt", async () => {
    const theme = await fresh();
    const f = fakeWindow({}, true);
    theme.saveTheme("pflaume");
    theme.saveMode("dunkel");
    f.device();
    expect(f.dataset).toEqual({ theme: "pflaume", mode: "dark" });
    expect(theme.readTheme()).toBe("pflaume");
  });
});

describe("tdd-review #2224: nicht gespeicherte Wahl beim Wechsel des Geräts", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("behält die nicht gespeicherte Wahl, wenn das Gerät zwischen hell und dunkel wechselt", async () => {
    vi.resetModules();
    const theme = await import("./theme.ts");
    const dataset: Record<string, string> = {};
    const device = { matches: false, listener: [] as (() => void)[] };
    const media = {
      get matches() {
        return device.matches;
      },
      addEventListener: (_: string, l: () => void) => device.listener.push(l),
      removeEventListener: () => {},
    };
    const window = { matchMedia: () => media } as Record<string, unknown>;
    const document = { documentElement: { dataset } };
    // Speicher gesperrt: lesen leer, schreiben wirft (wie im Block „blockierter Speicher“)
    const localStorage = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException("The operation is insecure.", "SecurityError");
      },
    };
    vi.stubGlobal("window", window);
    vi.stubGlobal("document", document);
    vi.stubGlobal("localStorage", localStorage);
    // Das Skript im <head> läuft zuerst und hängt sich an den Wechsel des Geräts
    new Function("window", "document", "localStorage", THEME_SCRIPT)(window, document, localStorage);
    theme.saveTheme("ozean");
    theme.saveMode("dunkel");
    expect(dataset).toEqual({ theme: "ozean", mode: "dark" });
    // Das Gerät wird dunkel: Die Wahl „Ozean · Dunkel“ soll bis zum Neuladen bleiben
    device.matches = true;
    for (const l of device.listener) l();
    expect(dataset).toEqual({ theme: "ozean", mode: "dark" });
  });

  it("zeigt nach einer Probe die nicht gespeicherte Wahl, auch wenn das Skript im <head> geladen ist", async () => {
    vi.resetModules();
    const theme = await import("./theme.ts");
    const dataset: Record<string, string> = {};
    const window = { matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }) } as Record<string, unknown>;
    const document = { documentElement: { dataset } };
    const localStorage = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException("The operation is insecure.", "SecurityError");
      },
    };
    vi.stubGlobal("window", window);
    vi.stubGlobal("document", document);
    vi.stubGlobal("localStorage", localStorage);
    new Function("window", "document", "localStorage", THEME_SCRIPT)(window, document, localStorage);
    theme.saveTheme("ozean");
    theme.saveMode("dunkel");
    theme.previewTheme({ theme: "pflaume", mode: "hell" });
    theme.previewTheme(null);
    expect(dataset).toEqual({ theme: "ozean", mode: "dark" });
  });

  it("liest wieder den Speicher, sobald er eine Wahl annimmt (Speicher war voll)", async () => {
    vi.resetModules();
    const theme = await import("./theme.ts");
    const values: Record<string, string> = {};
    let full = true;
    vi.stubGlobal("document", { documentElement: { dataset: {} } });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values[key] ?? null,
      setItem: (key: string, value: string) => {
        if (full) throw new DOMException("Quota", "QuotaExceededError");
        values[key] = value;
      },
    });
    theme.saveTheme("ozean");
    expect(theme.readTheme()).toBe("ozean");
    full = false;
    theme.saveTheme("graphit");
    expect(theme.readTheme()).toBe("graphit");
    // Ein anderer Tab speichert „Pflaume“: Dieser Tab liest den Speicher, keine alte flüchtige Wahl
    values["haben-theme"] = "pflaume";
    expect(theme.readTheme()).toBe("pflaume");
  });

  it("zeigt die Wahl aus einem anderen Tab auch an der Seite, nicht nur im Feld", async () => {
    vi.resetModules();
    const theme = await import("./theme.ts");
    const dataset: Record<string, string> = {};
    const values: Record<string, string> = { [THEME_KEY]: "wald", [MODE_KEY]: "hell" };
    const events: ((event: { key: string }) => void)[] = [];
    const window = {
      matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
      addEventListener: (_: string, l: (event: { key: string }) => void) => events.push(l),
      removeEventListener: () => {},
    } as Record<string, unknown>;
    const document = { documentElement: { dataset } };
    const localStorage = { getItem: (key: string) => values[key] ?? null, setItem: (key: string, value: string) => (values[key] = value) };
    vi.stubGlobal("window", window);
    vi.stubGlobal("document", document);
    vi.stubGlobal("localStorage", localStorage);
    new Function("window", "document", "localStorage", THEME_SCRIPT)(window, document, localStorage);
    const field = vi.fn();
    theme.subscribeTheme(field);
    // Der andere Tab speichert „Ozean · Dunkel“
    values[THEME_KEY] = "ozean";
    values[MODE_KEY] = "dunkel";
    for (const l of events) l({ key: MODE_KEY });
    expect(field).toHaveBeenCalled();
    expect(dataset).toEqual({ theme: "ozean", mode: "dark" });
  });
});
