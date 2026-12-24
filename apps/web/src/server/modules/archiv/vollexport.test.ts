import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dateispeicher } from "@speicherstadt/gobd-kern/dateispeicher";
import { unzipSync } from "fflate";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { belegVerschluesselung, speicherSchluessel } from "../../storage-verschluesselung.ts";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { JahresErgebnis } from "./vollexport.ts";

/** Jahre, deren Export mitten im ZIP scheitert, wie bei einer abgerissenen Verbindung oder mehr als 4 GB */
const scheitert = vi.hoisted(() => new Set<number>());
const rahmen = vi.hoisted(() => [] as boolean[]);
vi.mock("./export.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./export.ts")>();
  return {
    ...original,
    exportYear: async function* (...args: Parameters<typeof original.exportYear>) {
      if (!scheitert.has(args[0])) {
        const { isReadOnly } = await import("../../db/actor.ts");
        for await (const stueck of original.exportYear(...args)) {
          rahmen.push(isReadOnly());
          yield stueck;
        }
        return;
      }
      yield new Uint8Array(4096);
      throw new Error("mitten im ZIP");
    },
  };
});

/**
 * Läuft, sobald eine neue Datei angelegt ist, zum frühesten Zeitpunkt, zu dem ein Signal ankommen kann: bei open(), bevor der
 * Aufrufer das Ergebnis hat, bei openSync() erst nach dem laufenden Schritt, denn so lange wartet jedes Signal.
 */
const angelegt = vi.hoisted(() => ({ melden: null as ((pfad: string) => void) | null }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  const open: typeof original.open = async (pfad, flags, modus) => {
    const datei = await original.open(pfad, flags, modus);
    if (flags === "wx") angelegt.melden?.(String(pfad));
    return datei;
  };
  return { ...original, open, default: { ...original, open } };
});
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs")>();
  const openSync: typeof original.openSync = (pfad, flags, modus) => {
    const fd = original.openSync(pfad, flags, modus);
    const { melden } = angelegt;
    if (flags === "wx" && melden) setImmediate(() => melden(String(pfad)));
    return fd;
  };
  return { ...original, openSync, default: { ...original, openSync } };
});

const CLI = fileURLToPath(new URL("./vollexport-cli.ts", import.meta.url));
const NOW = new Date("2026-10-02T10:00:00Z");
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3, 0xff, 0xd9]);
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

describe.skipIf(!testDatabaseUrl)("haben export (Postgres)", () => {
  let sql: postgres.Sql;
  let modul: typeof import("./vollexport.ts");
  let ordner: string;

  /** Zeilen ohne Trigger anlegen oder ändern: festgeschriebene Angebote und Zeitpunkte im Änderungsprotokoll */
  const ohneTrigger = (work: (tx: postgres.TransactionSql) => Promise<unknown>) =>
    sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await work(tx);
    });

  beforeAll(async () => {
    sql = await setupTestDb({ echtePdf: true });
    modul = await import("./vollexport.ts");
    const { storeFile } = await import("../../storage.ts");
    const cash = await import("../bank/cash.ts");
    await sql`insert into company (id, name, strasse, plz, ort, steuernummer, bundesland, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', '198/113/10010', 'BY', 'ist', 'SKR03')`;
    await sql`insert into documents (sha256, filename, mime_type, size, supplier_name, document_date)
      values (${await storeFile(JPEG)}, 'quittung.jpg', 'image/jpeg', ${JPEG.length}, 'Müller', '2024-05-01')`;
    await cash.createCashEntry("test", { kind: "einlage", date: "2026-10-01", amount: 15_000, text: "Wechselgeld" }, "2026-10-02");
    await ohneTrigger(async (tx) => {
      // Alles bisher im Protokoll gehört zu 2026, egal wann der Test läuft
      await tx`update audit_log set at = '2026-10-01T10:00:00Z'`;
      // 00:30 Uhr am 01.01.2020 in deutscher Zeit
      await tx`update audit_log set at = '2019-12-31T23:30:00Z' where seq = 1`;
      await tx`insert into quotes (status, number, locked_at, issue_date, valid_until, net, tax, gross) values
        ('final', 'AN-2021-001', now(), '2021-03-01', '2021-04-01', 10000, 1900, 11900),
        ('draft', null, null, '2018-03-01', '2018-04-01', 10000, 1900, 11900)`;
    });
  }, 60_000);

  beforeEach(() => {
    ordner = mkdtempSync(join(tmpdir(), "vollexport-"));
  });
  afterEach(() => {
    scheitert.clear();
    angelegt.melden = null;
    chmodSync(ordner, 0o700);
    rmSync(ordner, { recursive: true, force: true });
  });
  afterAll(async () => {
    await sql?.end();
  });

  const exportieren = async (jahre?: number[]) => {
    const gemeldet: JahresErgebnis[] = [];
    const ergebnisse = await modul.vollexport({ verzeichnis: ordner, jahre, now: NOW, melden: (e) => gemeldet.push(e) });
    expect(gemeldet).toEqual(ergebnisse);
    return ergebnisse;
  };
  const name = (jahr: number) => `Haben-${jahr}-2026-10-02.zip`;
  const inhalt = () => readdirSync(ordner).sort();
  const summen = () => readFileSync(join(ordner, "PRUEFSUMMEN.txt"), "utf8");
  const erwarteteSummen = (dateien: string[]) => dateien.map((datei) => `${sha256(readFileSync(join(ordner, datei)))}  ${datei}\n`).join("");
  const protokoll = async () => (await sql`select (select count(*)::int from audit_log) as zeilen, (select seq from audit_chain) as kopf`)[0];

  it("schreibt je Jahr mit Daten ein ZIP, auch nur mit Angebot oder Änderungsprotokoll, und die Prüfsummen dazu", async () => {
    const ergebnisse = await exportieren();
    const dateien = [2020, 2021, 2024, 2025, 2026].map(name);
    expect(ergebnisse.map((e) => e.datei)).toEqual(dateien);
    expect(inhalt()).toEqual([...dateien, "PRUEFSUMMEN.txt"].sort());
    expect(summen()).toBe(erwarteteSummen(dateien));
    // Prüfbar wie in der Doku
    const pruefung = spawnSync("sha256sum", ["-c", "PRUEFSUMMEN.txt"], { cwd: ordner, encoding: "utf8" });
    expect(pruefung.status, pruefung.stderr).toBe(0);
  }, 60_000);

  it("schreibt denselben Inhalt wie der Download", async () => {
    await exportieren([2024, 2026]);
    const { exportYear } = await import("./export.ts");
    for (const jahr of [2024, 2026]) {
      const stuecke: Uint8Array[] = [];
      for await (const stueck of exportYear(jahr, NOW)) stuecke.push(stueck);
      const download = unzipSync(Buffer.concat(stuecke));
      const datei = unzipSync(readFileSync(join(ordner, name(jahr))));
      expect(Object.keys(datei)).toEqual(Object.keys(download));
      for (const [pfad, bytes] of Object.entries(download)) expect(Buffer.from(datei[pfad]!).equals(bytes), pfad).toBe(true);
    }
  }, 60_000);

  it("schreibt mit --jahr nur diese Jahre, doppelte einmal, mit einer gemeinsamen Prüfsummendatei", async () => {
    expect((await exportieren([2026, 2024, 2026])).map((e) => e.jahr)).toEqual([2024, 2026]);
    expect(inhalt()).toEqual([name(2024), name(2026), "PRUEFSUMMEN.txt"]);
    expect(summen()).toBe(erwarteteSummen([name(2024), name(2026)]));
  }, 60_000);

  it("räumt bei einem Abbruch auch die Datei weg, die in diesem Moment entstanden ist (#3844)", async () => {
    const beimAbbruch: { pfad: string; liegtNoch: boolean }[] = [];
    angelegt.melden = (pfad) => {
      modul.vorlaeufigeEntfernen();
      beimAbbruch.push({ pfad, liegtNoch: existsSync(pfad) });
    };
    // In Wirklichkeit endet der Prozess mit dem Abbruch; hier läuft er weiter und meldet das Jahr als gescheitert
    await exportieren([2024]);
    expect(beimAbbruch[0]).toEqual({ pfad: join(realpathSync(ordner), `${name(2024)}.teil`), liegtNoch: false });
  }, 60_000);

  it("lässt bei einem Abbruch eine fremde Datei mit dem vorläufigen Namen liegen (#3844)", async () => {
    // Sie entsteht erst während des Laufs; eine schon vorhandene lehnt er vorher ab
    angelegt.melden = () => {
      angelegt.melden = null;
      writeFileSync(join(ordner, `${name(2026)}.teil`), "fremd");
    };
    const [, zweites] = await exportieren([2024, 2026]);
    expect(zweites).toMatchObject({ jahr: 2026, fehler: { code: "EEXIST" } });
    modul.vorlaeufigeEntfernen();
    expect(readFileSync(join(ordner, `${name(2026)}.teil`), "utf8")).toBe("fremd");
  }, 60_000);

  it("lässt nur den Besitzer lesen", async () => {
    await exportieren([2024]);
    for (const datei of inhalt()) expect(statSync(join(ordner, datei)).mode & 0o777, datei).toBe(0o600);
  });

  it("schreibt nichts in die Datenbank und lässt das Änderungsprotokoll, wie es ist", async () => {
    const vorher = await protokoll();
    await exportieren();
    expect(await protokoll()).toEqual(vorher);
  }, 60_000);

  it("lässt den ganzen Lauf im Nur-Lesen-Rahmen", async () => {
    rahmen.length = 0;
    await exportieren([2024]);
    expect(rahmen.length).toBeGreaterThan(1);
    expect(new Set(rahmen)).toEqual(new Set([true]));
  }, 60_000);

  it("legt fehlende Firmendaten nicht an, sondern nennt sie", async () => {
    await sql`create table firma_beiseite as select * from company`;
    await ohneTrigger((tx) => tx`delete from company`);
    const vorher = await protokoll();
    try {
      await expect(exportieren([2024])).rejects.toThrow("noch keine Firmendaten");
      expect(await sql`select id from company`).toHaveLength(0);
      expect(await protokoll()).toEqual(vorher);
      expect(inhalt()).toEqual([]);
    } finally {
      await ohneTrigger((tx) => tx`insert into company select * from firma_beiseite`);
      await sql`drop table firma_beiseite`;
    }
  });

  it.each(["PRUEFSUMMEN.txt", "Haben-2024-2026-10-02.zip", "Haben-2024-2026-10-02.zip.teil"])("überschreibt nichts: %s liegt schon da", async (vorhanden) => {
    writeFileSync(join(ordner, vorhanden), "alt");
    await expect(exportieren([2024, 2026])).rejects.toThrow(vorhanden);
    expect(inhalt()).toEqual([vorhanden]);
    expect(readFileSync(join(ordner, vorhanden), "utf8")).toBe("alt");
  });

  it("Angriff: folgt keinem untergeschobenen Link auf eine Datei außerhalb des Verzeichnisses", async () => {
    const fremd = join(ordner, "..", `fremd-${randomBytes(4).toString("hex")}`);
    symlinkSync(fremd, join(ordner, "PRUEFSUMMEN.txt"));
    await expect(exportieren([2024])).rejects.toThrow("PRUEFSUMMEN.txt");
    expect(existsSync(fremd)).toBe(false);
  });

  it.each(["", ".teil"])(
    "überschreibt auch nicht, was erst während des Exports entsteht (Endung „%s“)",
    async (endung) => {
      const spaeter = join(ordner, `${name(2024)}${endung}`);
      const ergebnisse = await modul.vollexport({
        verzeichnis: ordner,
        jahre: [2023, 2024],
        now: NOW,
        melden: ({ jahr }) => {
          if (jahr === 2023) writeFileSync(spaeter, "fremd");
        },
      });
      expect(ergebnisse).toMatchObject([
        { jahr: 2023, bytes: expect.any(Number) },
        { jahr: 2024, fehler: expect.anything() },
      ]);
      expect(readFileSync(spaeter, "utf8")).toBe("fremd");
      expect(summen()).toBe(erwarteteSummen([name(2023)]));
    },
    60_000,
  );

  it("nennt ein fehlendes Verzeichnis und legt es nicht an", async () => {
    const fehlt = join(ordner, "fehlt");
    await expect(modul.vollexport({ verzeichnis: fehlt, now: NOW })).rejects.toThrow(`Das Verzeichnis ${fehlt} gibt es nicht`);
    expect(existsSync(fehlt)).toBe(false);
  });

  it("lehnt eine Datei als Ziel ab", async () => {
    const datei = join(ordner, "datei");
    writeFileSync(datei, "alt");
    await expect(modul.vollexport({ verzeichnis: datei, now: NOW })).rejects.toThrow("ist kein Verzeichnis");
  });

  it.skipIf(process.getuid?.() === 0)("nennt ein nicht beschreibbares Verzeichnis mit der Benutzer-ID, bevor es rechnet", async () => {
    chmodSync(ordner, 0o500);
    await expect(exportieren([2024])).rejects.toThrow(`nicht beschreibbar (EACCES). Es muss dem Benutzer mit der ID ${process.getuid?.()} gehören`);
  });

  it.each(["", "ab"])("Angriff: legt die unverschlüsselten Archive nicht in die Belegablage (Unterordner „%s“)", async (unterordner) => {
    const ziel = join(process.env.DOCUMENTS_DIR!, unterordner);
    mkdirSync(ziel, { recursive: true });
    const vorher = readdirSync(ziel);
    const link = join(ordner, "link");
    symlinkSync(ziel, link);
    for (const verzeichnis of [ziel, link]) await expect(modul.vollexport({ verzeichnis, now: NOW })).rejects.toThrow("Belegablage");
    expect(readdirSync(ziel)).toEqual(vorher);
  });

  it("lässt nach einem Fehler mitten im Jahr kein halbes ZIP liegen und macht mit den übrigen weiter", async () => {
    scheitert.add(2024);
    const ergebnisse = await exportieren([2024, 2025]);
    expect(ergebnisse).toMatchObject([
      { jahr: 2024, fehler: expect.objectContaining({ message: "mitten im ZIP" }) },
      { jahr: 2025, bytes: expect.any(Number) },
    ]);
    expect(inhalt()).toEqual([name(2025), "PRUEFSUMMEN.txt"]);
    expect(summen()).toBe(erwarteteSummen([name(2025)]));
  }, 60_000);

  it("schreibt ein Jahr außerhalb von 2000 bis 2100 nicht von selbst, nennt es aber; mit --jahr geht es", async () => {
    await ohneTrigger((tx) => tx`update documents set document_date = '0202-05-01' where document_date = '2024-05-01'`);
    try {
      const ergebnisse = await exportieren();
      const [erstes, ...weitere] = ergebnisse;
      expect(erstes).toMatchObject({ jahr: 202, fehler: { message: expect.stringContaining("--jahr 0202") } });
      expect(weitere.length).toBeGreaterThan(0);
      expect(weitere.every((e) => "sha256" in e)).toBe(true);
      expect(inhalt()).not.toContain(name(202));

      rmSync(join(ordner, "PRUEFSUMMEN.txt"));
      expect(await exportieren([202])).toMatchObject([{ jahr: 202, bytes: expect.any(Number) }]);
      expect(Object.keys(unzipSync(readFileSync(join(ordner, name(202)))))).toContainEqual(expect.stringMatching(/^belege\/0202-05-01_.*\.jpg$/));
    } finally {
      await ohneTrigger((tx) => tx`update documents set document_date = '2024-05-01' where document_date = '0202-05-01'`);
    }
  }, 60_000);

  it("zieht die Grenze genau bei 2000 und 2100 und nennt für jedes andere Jahr nur einen Weg, den es gibt", async () => {
    const tage = ["1999-12-31", "2000-01-01", "2100-12-31", "2101-01-01", "2205-05-01", "9999-12-31"];
    for (const [i, tag] of tage.entries())
      await sql`insert into documents (sha256, filename, mime_type, size, document_date) values (${String(i).repeat(64)}, 'grenze.pdf', 'application/pdf', 3, ${tag})`;
    try {
      const ergebnisse = await exportieren();
      const geschrieben = ergebnisse.flatMap((e) => ("sha256" in e ? [e.jahr] : []));
      const genannt = new Map(ergebnisse.flatMap((e) => ("fehler" in e ? [[e.jahr, (e.fehler as Error).message] as const] : [])));
      expect(geschrieben).toEqual(expect.arrayContaining([2000, 2100]));
      expect([...genannt.keys()]).toEqual([1999, 2101, 2205, 9999]);
      // Eine Anlage läuft nur in die Jahre bis 2000 hinein, danach sucht der Lauf selbst
      expect(genannt.get(1999)).toContain("Anlage");
      expect(genannt.get(2101)).toContain("--jahr 2101");
      expect(genannt.get(2101)).not.toContain("Anlage");
      // --jahr nimmt höchstens 9998
      expect(genannt.get(9999)).not.toContain("--jahr 9999");
    } finally {
      await ohneTrigger((tx) => tx`delete from documents where filename = 'grenze.pdf'`);
    }
  }, 60_000);

  it("schreibt ohne ein fertiges Jahr keine Prüfsummen", async () => {
    scheitert.add(2024);
    await exportieren([2024]);
    expect(inhalt()).toEqual([]);
  });

  describe("als eigener Prozess", () => {
    const umgebung = (zusatz: Record<string, string> = {}) => ({ ...process.env, ...zusatz });
    const haben = (args: string[], zusatz?: Record<string, string>) =>
      spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", timeout: 60_000, env: umgebung(zusatz) });

    it("endet von selbst mit 0, auch nach dem PDF des Kassenbuchs und an einer Datenbank, die nur lesen lässt", () => {
      const url = new URL(process.env.DATABASE_URL!);
      url.searchParams.set("default_transaction_read_only", "on");
      const lauf = haben([ordner, "--jahr", "2024", "--jahr=2026"], { DATABASE_URL: url.href });
      expect(lauf.status, lauf.stderr).toBe(0);
      expect(lauf.stderr).toBe("");
      const [erstes, zweites, summendatei] = inhalt();
      expect(lauf.stdout).toMatch(new RegExp(`^${erstes}: [\\d,]+ KB\\n${zweites}: [\\d,]+ KB\\n`));
      expect(lauf.stdout).toContain(`Fertig: 2 Jahresarchive und ${summendatei} in ${ordner}`);
      const kasse = unzipSync(readFileSync(join(ordner, zweites!)))["kasse/kassenbuch.pdf"];
      expect(Buffer.from(kasse!).subarray(0, 5).toString()).toBe("%PDF-");
    }, 60_000);

    it.each(["0202", "9998"])("nimmt mit --jahr %s auch ein Jahr, das nur aus einem Tippfehler stammen kann", (jahr) => {
      const lauf = haben([ordner, "--jahr", jahr]);
      expect(lauf.status, lauf.stderr).toBe(0);
      expect(inhalt()).toHaveLength(2);
    });

    it("nennt fehlende Belegdateien auf stderr ohne Steuerzeichen, das ZIP entsteht mit FEHLER.txt", async () => {
      await sql`insert into documents (sha256, filename, mime_type, size, document_date)
        values (${"0".repeat(64)}, ${"weg\u001b[2J\n.pdf"}, 'application/pdf', 3, '2023-01-01')`;
      try {
        const lauf = haben([ordner, "--jahr", "2023"]);
        expect(lauf.status, lauf.stderr).toBe(0);
        expect(lauf.stderr).toContain("Im Archiv 2023 fehlt 1 Datei");
        expect(lauf.stderr).toMatch(/^ {2}Beleg \S+ \(weg \[2J \.pdf\): Datei nicht lesbar/m);
        const zip = unzipSync(readFileSync(join(ordner, inhalt()[0]!)));
        expect(Buffer.from(zip["FEHLER.txt"]!).toString()).toContain("Datei nicht lesbar");
      } finally {
        await ohneTrigger((tx) => tx`delete from documents where sha256 = ${"0".repeat(64)}`);
      }
    }, 60_000);

    it("nennt höchstens 20 fehlende Dateien je Jahr einzeln", async () => {
      await sql`insert into documents (sha256, filename, mime_type, size, document_date)
        select repeat('1', 62) || nr, 'weg.pdf', 'application/pdf', 3, '2022-01-01' from generate_series(10, 31) nr`;
      try {
        const lauf = haben([ordner, "--jahr", "2022"]);
        expect(lauf.stderr).toContain("Im Archiv 2022 fehlen 22 Dateien");
        expect(lauf.stderr.match(/^ {2}Beleg /gm)).toHaveLength(20);
        expect(lauf.stderr).toContain("  … und 2 weitere");
      } finally {
        await ohneTrigger((tx) => tx`delete from documents where document_date = '2022-01-01'`);
      }
    }, 60_000);

    it("legt einen verschlüsselt gespeicherten Beleg lesbar ins ZIP", async () => {
      const schluessel = randomBytes(32).toString("base64");
      const belege = mkdtempSync(join(tmpdir(), "vollexport-belege-"));
      try {
        await dateispeicher({ verzeichnis: () => belege, verschluesselung: belegVerschluesselung(speicherSchluessel(schluessel)!) }).speichern(JPEG);
        const lauf = haben([ordner, "--jahr", "2024"], { DOCUMENTS_DIR: belege, STORAGE_ENCRYPTION_KEY: schluessel });
        expect(lauf.status, lauf.stderr).toBe(0);
        const zip = unzipSync(readFileSync(join(ordner, inhalt()[0]!)));
        const beleg = Object.keys(zip).find((pfad) => pfad.endsWith(".jpg"));
        expect(zip[beleg!]).toEqual(JPEG);
      } finally {
        rmSync(belege, { recursive: true, force: true });
      }
    }, 60_000);

    it.each([
      ["ohne Schlüssel", ""],
      ["mit einem anderen Schlüssel", randomBytes(32).toString("base64")],
    ])(
      "endet %s mit 1 und exportiert nichts, wenn die Belegdateien verschlüsselt liegen",
      async (_, eingetragen) => {
        const belege = mkdtempSync(join(tmpdir(), "vollexport-belege-"));
        try {
          const richtig = speicherSchluessel(randomBytes(32).toString("base64"))!;
          await dateispeicher({ verzeichnis: () => belege, verschluesselung: belegVerschluesselung(richtig) }).speichern(JPEG);
          const lauf = haben([ordner, "--jahr", "2024"], { DOCUMENTS_DIR: belege, STORAGE_ENCRYPTION_KEY: eingetragen });
          expect(lauf.status, lauf.stdout + lauf.stderr).toBe(1);
          expect(lauf.stderr).toContain("STORAGE_ENCRYPTION_KEY");
          // Bei Compose haben App und Befehl denselben Schlüssel; dann hilft nur, was die App beim Start meldet
          expect(lauf.stderr).toContain("Startet auch die App nicht, steht der nächste Schritt in ihrem Log.");
          expect(lauf.stderr).not.toContain(eingetragen || "kein Schlüssel");
          expect(inhalt()).toEqual([]);
        } finally {
          rmSync(belege, { recursive: true, force: true });
        }
      },
      60_000,
    );

    it("Angriff: gibt bei einer nicht erreichbaren Datenbank keine Zugangsdaten aus und endet mit 1", () => {
      const lauf = haben([ordner], { DATABASE_URL: "postgres://haben:geheimes-passwort@127.0.0.1:1/haben" });
      expect(lauf.status).toBe(1);
      expect(lauf.stderr).toContain("ECONNREFUSED");
      expect(lauf.stdout + lauf.stderr).not.toMatch(/geheimes-passwort|select|at .*\.ts/i);
      expect(inhalt()).toEqual([]);
    }, 30_000);

    it("Angriff: nennt bei einem Fehler der Datenbank mitten im Jahr nur den Code, nicht die Abfrage, und endet mit 1", async () => {
      await sql`alter table cash_entries rename to cash_entries_weg`;
      try {
        const lauf = haben([ordner, "--jahr", "2026"]);
        expect(lauf.status).toBe(1);
        expect(lauf.stderr).toBe("2026 nicht exportiert: Fehler 42P01\nUnvollständig: 1 von 1 Jahren fehlt.\n");
        expect(inhalt()).toEqual([]);
      } finally {
        await sql`alter table cash_entries_weg rename to cash_entries`;
      }
    }, 60_000);

    it("nennt ein vorhandenes Ergebnis und endet mit 1", () => {
      writeFileSync(join(ordner, "PRUEFSUMMEN.txt"), "alt");
      const lauf = haben([ordner, "--jahr", "2024"]);
      expect(lauf.status).toBe(1);
      expect(lauf.stderr).toContain("PRUEFSUMMEN.txt");
      expect(inhalt()).toEqual(["PRUEFSUMMEN.txt"]);
    }, 30_000);

    it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)(
      "lässt nach %s kein halbes ZIP liegen und endet mit 1",
      async (signal) => {
        let kind: ChildProcess | undefined;
        const ende = await sql.begin(async (tx) => {
          // Der Export wartet beim ersten Jahr auf die Belege, das vorläufige ZIP liegt dann schon da
          await tx`lock table documents in access exclusive mode`;
          kind = spawn(process.execPath, [CLI, ordner, "--jahr", "2024"], { env: umgebung(), stdio: ["ignore", "ignore", "pipe"] });
          let stderr = "";
          kind.stderr!.on("data", (text) => (stderr += text));
          const beendet = new Promise<number | null>((resolve) => kind!.on("close", resolve));
          await expect.poll(inhalt, { timeout: 20_000 }).toEqual([expect.stringMatching(/\.zip\.teil$/)]);
          kind.kill(signal);
          return { code: await beendet, stderr };
        });
        expect(ende.code).toBe(1);
        expect(ende.stderr).toContain("Abgebrochen");
        expect(inhalt()).toEqual([]);
      },
      60_000,
    );
  });
});
