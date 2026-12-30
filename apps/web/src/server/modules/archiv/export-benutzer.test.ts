import { unzipSync } from "fflate";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { today } from "../../today.ts";

const TOKEN = "11111111-2222-4333-8444-555555555555";

// #4423: Jede Kennung aus der Spalte „Benutzer“ in audit.csv lässt sich im selben Archiv zuordnen, auch ohne laufende Instanz
describe.skipIf(!testDatabaseUrl)("Benutzer im Jahresarchiv (Postgres)", () => {
  let sql: postgres.Sql;
  const jahr = Number(today().slice(0, 4));
  const kette = { vorher: "", nachher: "" };
  const archive: Record<string, Record<string, string>> = {};

  /** Eine Änderung, die im Audit-Log unter `actor` steht */
  const aendern = (actor: string) =>
    sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', ${actor}, true)`;
      await tx`insert into contacts (name) values (${`Kontakt von ${actor.slice(0, 20)}`})`;
    });

  const kopf = async () => {
    const { chainHead, checkPruefwert } = await import("../auswertungen/index.ts");
    const head = await chainHead();
    expect(await checkPruefwert(head!.seq, head!.hash)).toMatchObject({ status: "ok" });
    return head!.hash;
  };

  async function archiv(leser: "inhaber" | "steuerberatung", year = jahr): Promise<Record<string, string>> {
    const { exportYear } = await import("./export.ts");
    const teile: Uint8Array[] = [];
    for await (const teil of exportYear(year, new Date(), [], leser)) teile.push(teil);
    return Object.fromEntries(Object.entries(unzipSync(Buffer.concat(teile))).map(([pfad, inhalt]) => [pfad, Buffer.from(inhalt).toString("utf8")]));
  }

  const zeilen = (csv: string | undefined) => (csv ?? "").replace("\uFEFF", "").trimEnd().split("\r\n").slice(1);
  const zeilenZu = (kennung: string, leser = "inhaber") => zeilen(archive[leser]!["protokoll/benutzer.csv"]).filter((z) => z.startsWith(`${kennung};`));

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into company (id, name) values (1, 'Mustermann IT') on conflict (id) do nothing`;
    await sql`insert into "user" (id, name, email, role, created_at) values
      ('konto-max', 'Max Mustermann', 'max.neu@example.com', 'inhaber', '2026-01-05T09:00:00Z'),
      ('konto-kanzlei', 'Kanzlei Beispiel', 'kanzlei@example.com', 'steuerberatung', '2026-01-06T09:00:00Z'),
      ('konto-weg', 'Erika Beispiel', 'erika@example.com', 'vertrieb', '2026-01-07T09:00:00Z'),
      ('konto-sso', 'Sam Beispiel', 'sam@example.com', null, '2026-01-08T09:00:00Z')`;
    // Die Adresse hat gewechselt, die frühere steht nur noch im Audit-Log
    await sql`update "user" set email = 'max@example.com' where id = 'konto-max'`;
    await sql`update "user" set email = 'max.neu@example.com' where id = 'konto-max'`;
    // SSO: Die Rolle steht nicht am Konto, sondern an der Anmeldung; die aus dem Folgejahr zählt für dieses Archiv nicht
    await sql`insert into user_logins (user_id, role, method, at) values
      ('konto-sso', 'vertrieb', 'sso', ${`${jahr}-01-01T08:00:00Z`}),
      ('konto-sso', 'inhaber', 'sso', ${`${jahr}-01-02T08:00:00Z`}),
      ('konto-sso', 'steuerberatung', 'sso', ${`${jahr + 1}-06-01T08:00:00Z`})`;
    await sql`insert into mcp_tokens (id, name, token_hash, prefix, scopes, created_at, expires_at, revoked_at) values
      (${TOKEN}, 'Shop: Nord', 'h-1', 'hb_1', ${["kontakte:schreiben"]}, '2026-02-01T09:00:00Z', '2099-01-01T00:00:00Z', '2026-03-01T09:00:00Z')`;
    for (const actor of [
      "konto-max",
      "max@example.com",
      "konto-weg",
      "konto-sso",
      `api:${TOKEN}:Shop: Nord`,
      "api:Altes Token",
      "system:bankabruf",
      "verschollen",
    ]) {
      await aendern(actor);
    }
    await aendern("erika@example.com");
    await sql`delete from "user" where id = 'konto-weg'`;
    // Die Adresse des entfernten Kontos wurde später neu vergeben.
    await sql`update "user" set email = 'erika@example.com' where id = 'konto-kanzlei'`;
    kette.vorher = await kopf();
    archive.inhaber = await archiv("inhaber");
    archive.steuerberatung = await archiv("steuerberatung");
    archive.vorjahr = await archiv("inhaber", 2025);
    kette.nachher = await kopf();
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("ordnet jede Kennung aus audit.csv zu, auch im Archiv der Steuerberatung", () => {
    for (const leser of ["inhaber", "steuerberatung"]) {
      const kennungen = new Set(
        zeilen(archive[leser]!["protokoll/audit.csv"])
          .map((z) => z.split(";")[1]!)
          .filter(Boolean),
      );
      expect(kennungen.size).toBeGreaterThanOrEqual(8);
      for (const kennung of kennungen) expect(zeilenZu(kennung, leser), `${leser}: ${kennung}`).toHaveLength(1);
    }
    expect(archive.steuerberatung!["protokoll/benutzer.csv"]).toBe(archive.inhaber!["protokoll/benutzer.csv"]);
  });

  it("nennt Personen mit Name, Rolle und Zeitraum, auch entfernte Konten", () => {
    expect(archive.inhaber!["protokoll/benutzer.csv"]).toMatch(/^\uFEFFID;Art;Name;Rolle;Angelegt am;Entfernt am\r\n/);
    expect(zeilenZu("konto-max")).toEqual(["konto-max;Person;Max Mustermann;Inhaber;2026-01-05T09:00:00.000Z;"]);
    expect(zeilenZu("konto-kanzlei")).toEqual([]);
    expect(zeilenZu("konto-weg")[0]).toMatch(/^konto-weg;Person;Erika Beispiel;Angebote und Rechnungen;2026-01-07T09:00:00\.000Z;\d{4}-\d\d-\d\dT[\d:.]+Z$/);
  });

  it("nimmt bei einem SSO-Konto die Rolle der letzten Anmeldung bis zum Ende des Jahres", () => {
    expect(zeilenZu("konto-sso")).toEqual(["konto-sso;Person;Sam Beispiel;Inhaber;2026-01-08T09:00:00.000Z;"]);
  });

  it("ordnet ältere Einträge mit E-Mail-Adresse dem Konto zu, auch wenn sich die Adresse geändert hat", () => {
    expect(zeilenZu("max@example.com")).toEqual(["max@example.com;Person;Max Mustermann;Inhaber;2026-01-05T09:00:00.000Z;"]);
    expect(zeilenZu("erika@example.com")).toEqual(["erika@example.com;Nicht zugeordnet;;;;"]);
    // Adressen, die nicht als Kennung vorkommen, stehen nicht in der Datei
    for (const adresse of ["max.neu@example.com", "kanzlei@example.com"]) {
      expect(archive.inhaber!["protokoll/benutzer.csv"]).not.toContain(adresse);
    }
  });

  it("nennt API-Tokens und Dienste und sagt, was sich nicht zuordnen lässt", () => {
    expect(zeilenZu(`api:${TOKEN}:Shop: Nord`)).toEqual([`api:${TOKEN}:Shop: Nord;API-Token;Shop: Nord;;2026-02-01T09:00:00.000Z;2026-03-01T09:00:00.000Z`]);
    expect(zeilenZu("api:Altes Token")).toEqual(["api:Altes Token;API-Token;Altes Token;;;"]);
    expect(zeilenZu("system:bankabruf")).toEqual(["system:bankabruf;Dienst von Haben;bankabruf;;;"]);
    expect(zeilenZu("verschollen")).toEqual(["verschollen;Nicht zugeordnet;;;;"]);
  });

  it("nennt im Archiv eines früheren Jahres keine später angelegten Konten und behält frühere E-Mail-Zuordnungen", async () => {
    expect(archive.vorjahr!["protokoll/benutzer.csv"]).toBe("\uFEFFID;Art;Name;Rolle;Angelegt am;Entfernt am\r\n");

    const [vorher] = await sql<{ max: number }[]>`select coalesce(max(seq), 0)::int as max from audit_log`;
    await sql`insert into "user" (id, name, email, role, created_at) values
      ('konto-2024', 'Paula Vorjahr', 'paula@example.com', 'steuerberatung', '2024-02-01T09:00:00Z'),
      ('konto-bestand-2024', 'Berta Bestand', 'berta@example.com', 'vertrieb', '2024-03-01T09:00:00Z')`;
    for (const actor of ["paula@example.com", "sam@example.com", "konto-max", "konto-weg"]) await aendern(actor);
    await sql`delete from "user" where id = 'konto-2024'`;
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update audit_log set at = '2024-11-15T10:00:00Z' where seq > ${vorher!.max}`;
    });

    // Erst 2026 übernimmt ein bestehendes Konto die frei gewordene Adresse, nach deren Löschung ein neu angelegtes Konto
    await sql`update "user" set email = 'paula@example.com' where id = 'konto-bestand-2024'`;
    await sql`update "user" set email = 'berta.neu@example.com' where id = 'konto-bestand-2024'`;
    await sql`insert into "user" (id, name, email, role, created_at) values
      ('konto-2026-paula', 'Moritz Nachfolger', 'paula@example.com', 'vertrieb', '2026-03-01T09:00:00Z')`;

    const archiv2024 = await archiv("inhaber", 2024);
    const zeilen2024 = zeilen(archiv2024["protokoll/benutzer.csv"]);
    expect(zeilen2024).toEqual([
      "paula@example.com;Person;Paula Vorjahr;Steuerberatung;2024-02-01T09:00:00.000Z;2024-11-15T10:00:00.000Z",
      "konto-max;Nicht zugeordnet;;;;",
      "konto-weg;Nicht zugeordnet;;;;",
      "sam@example.com;Nicht zugeordnet;;;;",
    ]);
  });

  it("ordnet Konten vor dem Audit-Trigger über user oder den ersten späteren Audit-Eintrag bis Jahresende zu", async () => {
    const [vorher] = await sql<{ max: number }[]>`select coalesce(max(seq), 0)::int as max from audit_log`;
    await sql`insert into "user" (id, name, email, role, created_at) values
      ('konto-weg-2023', 'Fritz Entfernt', 'fritz.2023@example.com', 'steuerberatung', '2023-05-01T09:00:00Z')`;
    for (const actor of ["clara.2023@example.com", "dieter.2023@example.com", "fritz.2023@example.com"]) await aendern(actor);
    await sql`delete from "user" where id = 'konto-weg-2023'`;
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update audit_log set at = '2023-10-15T10:00:00Z' where seq > ${vorher!.max}`;
      // Ohne Audit-Trigger angelegte Konten: kein INSERT in audit_log
      await tx`insert into "user" (id, name, email, role, created_at) values
        ('konto-clara-2023', 'Clara Altbestand', 'clara.2023@example.com', 'steuerberatung', '2023-02-01T09:00:00Z'),
        ('konto-dieter-2023', 'Dieter Wechsel', 'dieter.2023@example.com', 'vertrieb', '2023-03-01T09:00:00Z'),
        ('konto-erna-2023', 'Erna Bestand', 'erna.2023@example.com', 'vertrieb', '2023-04-01T09:00:00Z'),
        ('konto-eva-2025', 'Eva Folgejahr', 'fritz.2023@example.com', 'steuerberatung', '2025-05-01T09:00:00Z')`;
    });

    // Erst 2026 wechseln Dieter und Eva ihre Adresse; Erna übernimmt Dieters frühere Adresse dauerhaft
    await sql`update "user" set email = 'dieter.2026@example.com' where id = 'konto-dieter-2023'`;
    await sql`update "user" set email = 'dieter.2023@example.com' where id = 'konto-erna-2023'`;
    await sql`update "user" set email = 'eva.2026@example.com' where id = 'konto-eva-2025'`;

    const archiv2023 = await archiv("inhaber", 2023);
    expect(zeilen(archiv2023["protokoll/benutzer.csv"])).toEqual([
      "clara.2023@example.com;Person;Clara Altbestand;Steuerberatung;2023-02-01T09:00:00.000Z;",
      "dieter.2023@example.com;Person;Dieter Wechsel;Angebote und Rechnungen;2023-03-01T09:00:00.000Z;",
      "fritz.2023@example.com;Person;Fritz Entfernt;Steuerberatung;2023-05-01T09:00:00.000Z;2023-10-15T10:00:00.000Z",
    ]);
  });

  it("lässt die Hash-Kette unverändert und beschreibt die Datei in LIESMICH.txt und index.xml", () => {
    expect(kette.nachher).toBe(kette.vorher);
    for (const leser of ["inhaber", "steuerberatung"]) {
      expect(archive[leser]!["LIESMICH.txt"]).toContain("protokoll/benutzer.csv");
      expect(archive[leser]!["index.xml"]).toContain("<URL>protokoll/benutzer.csv</URL>");
    }
  });
});
