import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Notizen am Kontakt (#2378): mit Autor und Zeit, änderbar und löschbar, jede Fassung im Audit-Log. Schnellsuche und
 * Kontaktliste finden den Kontakt über ihren Text. Alle Daten sind erfunden.
 */

describe.skipIf(!testDatabaseUrl)("Notizen am Kontakt (Postgres, #2378)", () => {
  let sql: postgres.Sql;
  let notes: typeof import("./contact-notes.ts");
  let contacts: typeof import("./contacts.ts");
  let suche: typeof import("./contact-search.ts");
  const lena = "nutzer-lena";
  const ole = "nutzer-ole";
  let nordwerk: string;
  let rheinpixel: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    notes = await import("./contact-notes.ts");
    contacts = await import("./contacts.ts");
    suche = await import("./contact-search.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate contact_notes, contact_persons, contact_versions, contacts, "user", audit_log cascade`;
    await sql`insert into "user" (id, name, email) values (${lena}, 'Lena Beispiel', 'lena@example.invalid'), (${ole}, 'Ole Muster', 'ole@example.invalid')`;
    const rows = await sql`insert into contacts (name, ort) values ('Nordwerk Software GmbH', 'Hamburg'), ('Rheinpixel GmbH', 'Köln') returning id`;
    [nordwerk, rheinpixel] = rows.map((row) => row.id as string) as [string, string];
  });

  const audit = async () =>
    (
      await sql`select action, actor, old_value ->> 'text' as alt, new_value ->> 'text' as neu from audit_log where table_name = 'contact_notes' order by seq`
    ).map((row) => ({ ...row }));

  it("schreibt, ändert und löscht eine Notiz mit Autor und Zeit; jede Fassung steht im Audit-Log", async () => {
    const id = await notes.createContactNote(lena, nordwerk, "  Rahmenvertrag bis 2027\nAnsprechpartnerin nur vormittags  ");
    const [neu] = await notes.listContactNotes(nordwerk);
    expect(neu).toMatchObject({
      id,
      text: "Rahmenvertrag bis 2027\nAnsprechpartnerin nur vormittags",
      createdByName: "Lena Beispiel",
      updatedAt: null,
      updatedByName: null,
      source: null,
    });
    expect(Math.abs(Date.now() - neu!.createdAt.getTime())).toBeLessThan(60_000);

    await notes.updateContactNote(ole, id, "Rahmenvertrag bis 2028");
    const [geaendert] = await notes.listContactNotes(nordwerk);
    expect(geaendert).toMatchObject({ text: "Rahmenvertrag bis 2028", createdByName: "Lena Beispiel", updatedByName: "Ole Muster" });
    expect(geaendert!.createdAt).toEqual(neu!.createdAt);
    expect(geaendert!.updatedAt).toBeInstanceOf(Date);

    await notes.deleteContactNote(ole, id);
    expect(await notes.listContactNotes(nordwerk)).toEqual([]);
    expect(await audit()).toEqual([
      { action: "INSERT", actor: lena, alt: null, neu: "Rahmenvertrag bis 2027\nAnsprechpartnerin nur vormittags" },
      { action: "UPDATE", actor: ole, alt: "Rahmenvertrag bis 2027\nAnsprechpartnerin nur vormittags", neu: "Rahmenvertrag bis 2028" },
      { action: "DELETE", actor: ole, alt: "Rahmenvertrag bis 2028", neu: null },
    ]);
  });

  it("zeigt nur die Notizen dieses Kontakts, die neueste zuerst", async () => {
    await sql`insert into contact_notes (contact_id, text, created_by, created_at) values
      (${nordwerk}, 'alt', ${lena}, '2024-03-01T09:00:00Z'), (${nordwerk}, 'neu', ${lena}, '2026-03-01T09:00:00Z'),
      (${rheinpixel}, 'fremd', ${lena}, '2025-03-01T09:00:00Z')`;
    expect((await notes.listContactNotes(nordwerk)).map((note) => note.text)).toEqual(["neu", "alt"]);
  });

  it("speichert dieselbe Fassung nicht noch einmal als Änderung", async () => {
    const id = await notes.createContactNote(lena, nordwerk, "Unverändert");
    await notes.updateContactNote(ole, id, " Unverändert ");
    expect((await notes.listContactNotes(nordwerk))[0]!.updatedAt).toBeNull();
    expect(await audit()).toHaveLength(1);
  });

  it("nimmt keine leere und keine überlange Notiz an, auch nicht beim Ändern", async () => {
    await expect(notes.createContactNote(lena, nordwerk, " \n ")).rejects.toThrow("Notiz ist leer");
    await expect(notes.createContactNote(lena, nordwerk, "x".repeat(10_001))).rejects.toThrow("höchstens 10.000 Zeichen");
    const id = await notes.createContactNote(lena, nordwerk, "x".repeat(10_000));
    await expect(notes.updateContactNote(lena, id, "")).rejects.toThrow("Notiz ist leer");
    expect(await audit()).toHaveLength(1);
  });

  it("nennt eine Notiz oder einen Kontakt, den es nicht mehr gibt", async () => {
    const fehlt = "00000000-0000-4000-8000-000000000001";
    await expect(notes.createContactNote(lena, fehlt, "Text")).rejects.toThrow("Kontakt nicht gefunden.");
    await expect(notes.updateContactNote(lena, fehlt, "Text")).rejects.toThrow("Notiz nicht gefunden.");
    await expect(notes.deleteContactNote(lena, fehlt)).rejects.toThrow("Notiz nicht gefunden.");
  });

  it("wartet auf ein laufendes Löschen des Kontakts und lehnt danach ab", async () => {
    let ergebnis: Promise<unknown> | undefined;
    await sql.begin(async (tx) => {
      await tx`select 1 from contacts where id = ${nordwerk} for update`;
      ergebnis = notes.createContactNote(lena, nordwerk, "Zu spät").catch((error: unknown) => error);
      await vi.waitFor(async () => {
        const [wartend] = await sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
        expect(wartend!.n).toBe(1);
      });
      await tx`delete from contacts where id = ${nordwerk}`;
    });
    expect(await ergebnis).toMatchObject({ message: "Kontakt nicht gefunden." });
  });

  it("findet den Kontakt in Schnellsuche und Kontaktliste über den Text und nennt die Stelle", async () => {
    await notes.createContactNote(lena, nordwerk, "Zahlt erst nach Rückfrage bei der Buchhaltung");
    await notes.createContactNote(lena, nordwerk, "Zweite Rückfrage im Herbst");
    const { hits } = await suche.searchContacts("ruckfrage");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ name: "Nordwerk Software GmbH", fundstelle: "Notiz: Zweite Rückfrage im Herbst" });
    expect((await contacts.listContacts(false, undefined, "Rückfrage", [], true)).map((c) => c.name)).toEqual(["Nordwerk Software GmbH"]);
    // Nur die Kontaktliste verlangt das, andere Aufrufer suchen nicht in Notizen
    expect(await contacts.listContacts(false, undefined, "Rückfrage")).toEqual([]);
    // Ein Betrag und zwei Zeichen suchen nicht in Texten, wie bei der Notiz am Beleg
    await notes.createContactNote(lena, rheinpixel, "Pauschale 89,90 € vereinbart");
    expect((await suche.searchContacts("89,90 €")).hits).toEqual([]);
    expect((await suche.searchContacts("Pa")).hits).toEqual([]);
  });

  it("nennt keine Stelle, wenn schon der Kontakt selbst passt, und lässt archivierte Kontakte weg", async () => {
    await notes.createContactNote(lena, nordwerk, "Nordwerk ist umgezogen");
    expect((await suche.searchContacts("Nordwerk")).hits).toMatchObject([{ name: "Nordwerk Software GmbH", fundstelle: null }]);
    expect((await suche.searchContacts({ id: nordwerk })).hits).toMatchObject([{ fundstelle: null }]);
    await contacts.setContactArchived(lena, nordwerk, true);
    expect((await suche.searchContacts("umgezogen")).hits).toEqual([]);
  });

  it("verdrängt keinen Kontakt, der selbst so heißt: Treffer nur über eine Notiz stehen hinten", async () => {
    const rows = await sql`insert into contacts (name) select 'Anlieger ' || i from generate_series(1, 6) i returning id`;
    for (const row of rows) await notes.createContactNote(lena, row.id as string, "Kennt Rheinpixel von der Messe");
    const { hits, more } = await suche.searchContacts("Rheinpixel");
    expect(hits.map((hit) => hit.name)).toEqual(["Rheinpixel GmbH", "Anlieger 1", "Anlieger 2", "Anlieger 3", "Anlieger 4"]);
    expect(hits.map((hit) => hit.fundstelle === null)).toEqual([true, false, false, false, false]);
    expect(more).toBe(true);
  });

  it("schützt die Tabelle gegen TRUNCATE", async () => {
    await expect(sql`truncate contact_notes`).rejects.toThrow();
  });
});
