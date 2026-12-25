import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareLocalOwner } from "../../db/local-owner.ts";
import { leeren, ohneTrigger, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Mehrere Inhaber im Standardmodus (#3937): zwei eigene Zugänge mit allen Rechten, gegenseitiges Sperren und Entfernen, was
 * dabei mit Tokens, Einladungen und Links geschieht, und wer im Änderungsprotokoll steht. Die Trigger prüft inhaber-schutz.test.ts.
 */

// Die Middleware liest die Kopfzeilen der laufenden Anfrage; im Test kommen sie von hier
const request = vi.hoisted(() => ({ headers: new Headers(), status: 200 }));
vi.mock("@tanstack/react-start/server", () => ({
  getRequestHeaders: () => request.headers,
  setResponseStatus: (status: number) => {
    request.status = status;
  },
  setResponseHeader: () => {},
}));

describe.skipIf(!testDatabaseUrl)("Mehrere Inhaber (Postgres)", () => {
  let sql: postgres.Sql;
  let auth: typeof import("../../auth.ts").auth;
  let zugang: typeof import("./index.ts");
  let middleware: typeof import("../../middleware.ts");
  let withActor: typeof import("../../db/actor.ts").withActor;
  let mcp: typeof import("../mcp/index.ts");
  let kalender: typeof import("../finanzamt/index.ts");
  let setupCode: string;
  type Konto = { id: string; cookie: string };
  let erika: Konto;
  let max: Konto;

  const password = "ein-sehr-langes-passwort";
  const cookieOf = (headers: Headers) =>
    headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");

  async function signUp(name: string, headers: Record<string, string>): Promise<Konto> {
    const { headers: response, response: body } = await auth().api.signUpEmail({
      body: { name, email: `${name.toLowerCase()}@example.de`, password },
      headers: new Headers(headers),
      returnHeaders: true,
    });
    return { id: body.user.id, cookie: cookieOf(response) };
  }
  const signIn = async (name: string) =>
    cookieOf(
      (await auth().api.signInEmail({ body: { email: `${name.toLowerCase()}@example.de`, password }, headers: new Headers(), returnHeaders: true })).headers,
    );
  async function einladen(von: Konto, name: string, role: "inhaber" | "steuerberatung" = "inhaber") {
    const { token } = await zugang.createInvitation(von.id, { label: name, role });
    return signUp(name, { "x-haben-einladung": token });
  }

  /** Ob die Sitzung eine Funktion nur für Inhaber erreicht und dort schreiben kann */
  async function schreibt({ id, cookie }: Konto): Promise<boolean> {
    request.headers = new Headers({ cookie });
    const server = (middleware.authMiddleware as unknown as { options: { server: (opts: unknown) => Promise<unknown> } }).options.server;
    const next = async ({ context }: { context: { user: { id: string } } }) => {
      expect(context.user.id).toBe(id);
      await withActor(id, (tx) => tx.execute("select 1"));
      return {};
    };
    return server({ next }).then(
      () => true,
      () => false,
    );
  }

  const aktive = async () => (await sql`select name from "user" where role = 'inhaber' and locked_at is null order by name`).map((row) => row.name as string);
  /** Erika sperrt oder entfernt Max, oder der Betreiber sperrt ihn mit local-owner.ts bei der Rückkehr aus dem SSO-Modus */
  const beenden = (aktion: "lockAccount" | "removeAccount" | "weitere-sperren") =>
    aktion === "weitere-sperren" ? prepareLocalOwner(sql, { userId: erika.id, apply: true, lockOthers: true }) : zugang[aktion](erika.id, max.id);
  /** Akteur des letzten Eintrags zu einer Zeile */
  const akteur = async (table: string, row: string, action: string) =>
    (await sql`select actor from audit_log where table_name = ${table} and row_id = ${row} and action = ${action} order by seq desc limit 1`)[0]?.actor;

  beforeAll(async () => {
    sql = await setupTestDb();
    ({ auth } = await import("../../auth.ts"));
    zugang = await import("./index.ts");
    middleware = await import("../../middleware.ts");
    ({ withActor } = await import("../../db/actor.ts"));
    mcp = await import("../mcp/index.ts");
    kalender = await import("../finanzamt/index.ts");
    setupCode = (await import("../../setup-code.ts")).setupCode();
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate "user", invitations, password_reset_links, mcp_tokens, token_events, company cascade`;
    erika = await signUp("Erika", { "x-haben-setup-code": setupCode });
    max = await einladen(erika, "Max");
  });

  it("zwei Inhaber haben je einen eigenen Zugang mit allen Rechten; die Einladung nennt die Rolle", async () => {
    expect((await zugang.listAccounts()).map(({ name, role }) => ({ name, role }))).toEqual([
      { name: "Erika", role: "inhaber" },
      { name: "Max", role: "inhaber" },
    ]);
    expect(await zugang.listInvitations()).toMatchObject([{ label: "Max", role: "inhaber", status: "eingeloest", acceptedEmail: "max@example.de" }]);
    expect([await schreibt(erika), await schreibt(max)]).toEqual([true, true]);
    // Auch der zweite lädt ein, bis hin zum dritten Inhaber
    const petra = await einladen(max, "Petra");
    expect(await schreibt(petra)).toBe(true);
  });

  it("jeder sperrt und entfernt den anderen, auch den, der ihn eingeladen hat; Sitzungen enden sofort", async () => {
    await zugang.lockAccount(max.id, erika.id);
    expect(await schreibt(erika)).toBe(false);
    await expect(signIn("Erika")).rejects.toThrow(/gesperrt/);
    await zugang.unlockAccount(max.id, erika.id);
    erika.cookie = await signIn("Erika");
    expect(await schreibt(erika)).toBe(true);

    await zugang.removeAccount(erika.id, max.id);
    expect(await schreibt(max)).toBe(false);
    expect(await aktive()).toEqual(["Erika"]);
  });

  it("den eigenen Zugang sperrt oder entfernt niemand selbst, der letzte aktive Inhaber bleibt", async () => {
    for (const aktion of [zugang.lockAccount, zugang.removeAccount]) await expect(aktion(max.id, max.id)).rejects.toThrow(/anderer Inhaber/);
    await zugang.lockAccount(erika.id, max.id);
    for (const aktion of [zugang.lockAccount, zugang.removeAccount]) {
      await expect(aktion(erika.id, erika.id)).rejects.toThrow(/anderer Inhaber/);
      await expect(aktion(max.id, erika.id)).rejects.toThrow(/nur ein aktiver Inhaber/);
    }
    expect(await aktive()).toEqual(["Erika"]);
  });

  it.each([
    ["lockAccount", "lockAccount"],
    ["removeAccount", "removeAccount"],
    ["lockAccount", "removeAccount"],
  ] as const)("sperren und entfernen sich beide gleichzeitig (%s, %s), gelingt genau eins", async (erste, zweite) => {
    const ergebnis = await Promise.allSettled([zugang[erste](erika.id, max.id), zugang[zweite](max.id, erika.id)]);
    expect(ergebnis.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(String((ergebnis.find((r) => r.status === "rejected") as PromiseRejectedResult).reason)).toMatch(/nur ein aktiver Inhaber/);
    expect(await aktive()).toHaveLength(1);
  });

  it("wer gesperrt ist, verwaltet nichts mehr, auch wenn seine Anfrage die Middleware schon hinter sich hat", async () => {
    const kanzlei = await einladen(erika, "Kanzlei", "steuerberatung");
    const { id } = await zugang.createInvitation(erika.id, { label: "offen" });
    await zugang.lockAccount(erika.id, max.id);
    for (const versuch of [
      () => zugang.createInvitation(max.id, { label: "Hintertür", role: "inhaber" }),
      () => zugang.revokeInvitation(max.id, id),
      () => zugang.unlockAccount(max.id, max.id),
      () => zugang.lockAccount(max.id, kanzlei.id),
      () => zugang.createPasswordLink(max.id, kanzlei.id),
      () => zugang.allowPasswordLogin(max.id, kanzlei.id),
      () => zugang.revokePasswordLink(max.id, kanzlei.id),
    ])
      await expect(versuch()).rejects.toThrow(/nur ein aktiver Inhaber/);
    // Ebenso wenig die Kanzlei, falls je eine Funktion ohne Rechteprüfung hierher führte
    await expect(zugang.createInvitation(kanzlei.id, { label: "x", role: "inhaber" })).rejects.toThrow(/nur ein aktiver Inhaber/);
  });

  it("das Änderungsprotokoll nennt, wer eingeladen, gesperrt, freigegeben und entfernt hat", async () => {
    const [einladung] = await sql`select id from invitations where user_id = ${max.id}`;
    expect(await akteur("invitations", einladung!.id, "INSERT")).toBe(erika.id);
    const petra = await einladen(max, "Petra");
    await zugang.lockAccount(petra.id, max.id);
    expect(await akteur("user", max.id, "UPDATE")).toBe(petra.id);
    await zugang.unlockAccount(erika.id, max.id);
    expect(await akteur("user", max.id, "UPDATE")).toBe(erika.id);
    await zugang.removeAccount(petra.id, max.id);
    expect(await akteur("user", max.id, "DELETE")).toBe(petra.id);
  });

  it.each([
    ["Sperren", "lockAccount"],
    ["Entfernen", "removeAccount"],
    ["Das Betreiberwerkzeug", "weitere-sperren"],
  ] as const)("%s deaktiviert die Tokens des Inhabers wie der Entzug der Gruppe; ein anderer übernimmt sie", async (_, aktion) => {
    await mcp.setMcpEnabled(erika.id, true);
    const seins = await mcp.createMcpToken({ name: "Auswertung", days: 30 }, new Date(), max.id);
    const ihres = await mcp.createMcpToken({ name: "Archiv", days: 30 }, new Date(), erika.id);
    const abo = await kalender.createCalendarToken(max.id);
    // Schon widerrufen: bekommt beim Sperren kein Ereignis mehr
    const widerrufen = await mcp.createMcpToken({ name: "Alt", days: 30 }, new Date(), max.id);
    await mcp.revokeMcpToken(max.id, widerrufen.id);
    const zugriff = async (token: string) =>
      (await mcp.authenticateMcp(new Request("http://localhost", { headers: { Authorization: `Bearer ${token}` } }))) !== null;
    expect([await zugriff(seins.token), await kalender.checkCalendarToken(abo)]).toEqual([true, true]);

    await beenden(aktion);
    expect([await zugriff(seins.token), await zugriff(ihres.token), await kalender.checkCalendarToken(abo)]).toEqual([false, true, false]);
    const actor = aktion === "weitere-sperren" ? "system:local-owner-recovery" : erika.id;
    expect(await sql`select actor, kind, action, responsible_id from token_events where action = 'deaktiviert' order by kind`).toEqual([
      { actor, kind: "api", action: "deaktiviert", responsible_id: max.id },
      { actor, kind: "kalender", action: "deaktiviert", responsible_id: max.id },
    ]);
    // Der Name bleibt lesbar, auch wenn es das Konto nicht mehr gibt
    expect((await mcp.listMcpTokens(new Date(), erika.id)).find((t) => t.id === seins.id)).toMatchObject({
      status: "deaktiviert",
      disabledReason: "inhaberrolle-entzogen",
      responsibleName: "Max",
      canTakeOver: true,
    });
    expect(await kalender.calendarTokenStatus(erika.id)).toMatchObject({ responsibleName: "Max", canTakeOver: true });

    // Freigeben allein macht sie nicht wieder gültig
    if (aktion !== "removeAccount") {
      await zugang.unlockAccount(erika.id, max.id);
      expect([await zugriff(seins.token), await kalender.checkCalendarToken(abo)]).toEqual([false, false]);
    }
    await mcp.reactivateMcpToken(erika.id, seins.id);
    await kalender.reactivateCalendarToken(erika.id);
    expect([await zugriff(seins.token), await kalender.checkCalendarToken(abo)]).toEqual([true, true]);
  });

  it("Entscheidungen eines entfernten Inhabers nennen weiter seinen Namen", async () => {
    const { ibanDecisions } = await import("../bank/document-payees.ts");
    const { fileStateHistory } = await import("../archiv/dateistand.ts");
    const id = "00000000-0000-4000-8000-000000003937";
    // Ohne Trigger und Fremdschlüssel: Hier zählt nur, wer entschieden hat, nicht der Beleg dahinter
    await ohneTrigger(sql, async (tx) => {
      await tx`delete from document_iban_decisions where document_id = ${id}`;
      await tx`delete from legacy_file_states where voucher_id = ${id}`;
      await tx`insert into document_iban_decisions (document_id, rechnungs_iban, wahl, decided_by) values (${id}, 'DE02120300000000202051', 'e-rechnung', ${max.id})`;
      await tx`insert into legacy_file_states (voucher_id, state, created_by) values (${id}, 'nachgeladen', ${max.id})`;
    });
    const namen = async () => [(await ibanDecisions([id])).get(id)?.[0]?.von, (await fileStateHistory(id))[0]?.by];
    expect(await namen()).toEqual(["Max", "Max"]);
    await zugang.removeAccount(erika.id, max.id);
    expect(await namen()).toEqual(["Max", "Max"]);
  });

  it("Notizen am Kontakt nennen einen entfernten Inhaber weiter als Autor und Bearbeiter", async () => {
    const notizen = await import("../stammdaten/contact-notes.ts");
    const kontakt = await withActor(erika.id, async (tx) => {
      const { schema } = await import("../../db/index.ts");
      return (await tx.insert(schema.contacts).values({ name: "Muster GmbH" }).returning({ id: schema.contacts.id }))[0]!.id;
    });
    const id = await notizen.createContactNote(max.id, kontakt, "Rückruf vereinbart");
    await notizen.updateContactNote(max.id, id, "Rückruf am Montag vereinbart");
    const namen = async () => (await notizen.listContactNotes(kontakt)).map((n) => [n.createdByName, n.updatedByName]);
    expect(await namen()).toEqual([["Max", "Max"]]);
    await zugang.removeAccount(erika.id, max.id);
    expect(await namen()).toEqual([["Max", "Max"]]);
  });

  it.each([
    ["Sperren", "lockAccount"],
    ["Entfernen", "removeAccount"],
    ["Das Betreiberwerkzeug", "weitere-sperren"],
  ] as const)("%s zieht Einladungen und Passwortlinks zurück, die der Inhaber erzeugt hat; die anderen gelten weiter", async (_, aktion) => {
    const kanzlei = await einladen(erika, "Kanzlei", "steuerberatung");
    const buero = await einladen(erika, "Buero", "steuerberatung");
    const seine = await zugang.createInvitation(max.id, { label: "Hintertür", role: "inhaber" });
    const ihre = await zugang.createInvitation(erika.id, { label: "Petra", role: "inhaber" });
    await einladen(max, "Buchhaltung", "steuerberatung");
    await zugang.createPasswordLink(max.id, kanzlei.id);
    await zugang.createPasswordLink(erika.id, buero.id);

    await beenden(aktion);
    const status = Object.fromEntries((await zugang.listInvitations()).map((i) => [i.id, i.status]));
    expect([status[seine.id], status[ihre.id]]).toEqual(["zurueckgezogen", "offen"]);
    // Eine schon eingelöste bleibt, wie sie ist
    expect(await sql`select revoked_at from invitations where label = 'Buchhaltung'`).toEqual([{ revoked_at: null }]);
    await expect(signUp("Fremd", { "x-haben-einladung": seine.token })).rejects.toThrow(/Einladung ist ungültig/);
    expect((await zugang.openPasswordLinks()).map((l) => l.userId)).toEqual([buero.id]);
  });

  it("Passwort und „Nur mit Passkey“ eines Inhabers setzt kein anderer zurück, sonst meldete er sich als dieser an", async () => {
    await expect(zugang.createPasswordLink(erika.id, max.id)).rejects.toThrow(/Passwort eines Inhabers/);
    await expect(zugang.revokePasswordLink(erika.id, max.id)).rejects.toThrow(/keinen Link/);
    await expect(zugang.allowPasswordLogin(erika.id, max.id)).rejects.toThrow(/local-owner/);
    // Auch ein Link an der App vorbei öffnet nichts
    const { openPasswordLink } = await import("../../passwort-link.ts");
    const { invitationHash } = await import("../../anmeldung.ts");
    await sql`insert into password_reset_links (token_hash, user_id, created_by, expires_at) values (${invitationHash("x")}, ${max.id}, ${erika.id}, now() + interval '1 day')`;
    expect(await openPasswordLink("x")).toBeNull();
  });

  it("Mails an den Inhaber gehen an den ersten, bis er gesperrt ist, dann an den nächsten", async () => {
    const { localOwnerEmail } = await import("../mail/recipient.ts");
    expect(await localOwnerEmail()).toBe("erika@example.de");
    await zugang.lockAccount(max.id, erika.id);
    expect(await localOwnerEmail()).toBe("max@example.de");
    await zugang.unlockAccount(max.id, erika.id);
    expect(await localOwnerEmail()).toBe("erika@example.de");
  });
});
