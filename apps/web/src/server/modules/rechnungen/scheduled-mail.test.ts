import { berlinInstant } from "@haben/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { actor, faellig, jetzt, lines, nachricht, postfachVoll, spaeter, termin, versandUmgebung } from "./test-geplanter-versand.ts";

/* Geplanter Versand (#4062): genau einmal, zur Berliner Stunde, und nie für ein Dokument, das inzwischen überholt ist */
describe.skipIf(!testDatabaseUrl)("Geplanter Versand (Postgres)", () => {
  const { u, planen, lauf, stand, angebot } = versandUmgebung({ mailTransport: () => import("../mail/mail.ts"), umsatzStand: kleinunternehmerStand });
  afterEach(() => vi.unstubAllEnvs());

  it("sendet zum Termin genau einmal, mit dem beim Planen gewählten Inhalt, und das Protokoll nennt den tatsächlichen Zeitpunkt", async () => {
    await planen();
    expect(await stand()).toEqual({
      id: expect.any(String),
      status: "planned",
      note: null,
      label: "12.05., 8 Uhr",
      to: nachricht.to,
      schedulerOff: false,
    });
    await lauf(new Date(faellig.getTime() - 1000));
    expect(u.sent).toEqual([]);

    const vorher = Date.now();
    expect(await lauf()).toEqual({ sent: 1, dropped: 0, errors: [] });
    expect(u.sent).toEqual([
      expect.objectContaining({ to: "einkauf@nordwerk.example", subject: "Ihre Rechnung", text: "Anbei wie besprochen.", bcc: "rechnung@testfirma.example" }),
    ]);
    expect(u.sent[0]!.attachments!.map((a) => a.filename)).toEqual(["Rechnung-2026-001-Testfirma.pdf"]);
    const [log] = await u.rechnungen.mailsForInvoice(u.rechnung.id);
    expect(log).toMatchObject({ kind: "rechnung", ok: true, recipient: "einkauf@nordwerk.example" });
    expect(log!.createdAt.getTime()).toBeGreaterThanOrEqual(vorher - 1000);

    // Auch nach einem Neustart und eine Stunde später ist nichts mehr zu tun
    await lauf(spaeter(1));
    expect(u.sent).toHaveLength(1);
    expect(await stand()).toBeNull();
  });

  it("setzt die Signatur (#4021) aus den Einstellungen beim Senden darunter, nicht die vom Planen", async () => {
    const { saveMailSignature } = await import("../mail/index.ts");
    await saveMailSignature(actor, { signature: "Max Mustermann", signatureLogo: false });
    await planen();
    await saveMailSignature(actor, { signature: "Erika Musterfrau", signatureLogo: false });
    await lauf();
    expect(u.sent.map((s) => s.text)).toEqual(["Anbei wie besprochen.\n\n-- \nErika Musterfrau"]);
  });

  it("sendet auch bei zwei gleichzeitigen Läufen nur einmal", async () => {
    await planen();
    u.beimSenden = () => new Promise((resolve) => setTimeout(resolve, 100));
    const laeufe = await Promise.all([lauf(), lauf(), lauf()]);
    expect(u.sent).toHaveLength(1);
    expect(laeufe.map((l) => l.sent).sort()).toEqual([0, 0, 1]);
  });

  it("trifft die Berliner Stunde auch an den Tagen der Zeitumstellung", async () => {
    await planen(u.rechnung, { date: "2026-10-25", hour: 8 });
    await lauf(new Date("2026-10-25T06:59:59Z"));
    expect(u.sent).toHaveLength(0);
    await lauf(new Date("2026-10-25T07:00:00Z"));
    expect(u.sent).toHaveLength(1);

    const zweites = await angebot();
    await planen(zweites, { date: "2027-03-28", hour: 8 });
    await lauf(new Date("2027-03-28T05:59:59Z"));
    expect(u.sent).toHaveLength(1);
    await lauf(new Date("2027-03-28T06:00:00Z"));
    expect(u.sent).toHaveLength(2);
    await expect(planen(await angebot(), { date: "2027-03-28", hour: 2 })).rejects.toThrow(/Zeitumstellung/);
  });

  it("sendet nach dem Abbrechen nicht mehr; während des Versands geht Abbrechen nicht", async () => {
    await planen();
    await u.rechnungen.cancelScheduledMail(actor, u.rechnung);
    await lauf();
    expect(u.sent).toHaveLength(0);
    expect(await stand()).toBeNull();

    await planen();
    u.beimSenden = async () => {
      await expect(u.rechnungen.cancelScheduledMail(actor, u.rechnung)).rejects.toThrow(/wird gerade gesendet/);
      await expect(planen()).rejects.toThrow(/wird gerade gesendet/);
      await expect(u.rechnungen.sendInvoiceMail(actor, u.rechnung.id, nachricht)).rejects.toThrow(/wird gerade gesendet/);
    };
    expect(await lauf()).toMatchObject({ sent: 1, errors: [] });
    expect(u.sent).toHaveLength(1);
  });

  it("ändert Termin und Inhalt desselben Eintrags", async () => {
    await planen();
    await u.rechnungen.planMail(actor, u.rechnung, { ...nachricht, subject: "Neuer Betreff" }, { date: "2026-05-13", hour: 14 }, jetzt);
    expect(await stand()).toMatchObject({ label: "13.05., 14 Uhr" });
    // Das Formular zeigt beim Ändern, was gewählt war, nicht noch einmal die Vorlage
    expect((await u.rechnungen.scheduleDraft(u.rechnung, jetzt))?.planned).toEqual({
      ...nachricht,
      id: expect.any(String),
      unresolved: false,
      subject: "Neuer Betreff",
      time: { date: "2026-05-13", hour: 14 },
      ansprechpartnerCopy: false,
      attachmentIds: [],
    });
    await lauf();
    expect(u.sent).toHaveLength(0);
    await lauf(berlinInstant("2026-05-13", 14)!);
    expect(u.sent.map((s) => s.subject)).toEqual(["Neuer Betreff"]);
  });

  it("sendet eine stornierte Rechnung nicht und vermerkt den Grund", async () => {
    await planen();
    await u.rechnungen.cancelInvoice(actor, u.rechnung.id, "2026-05-11");
    // Der Vermerk steht sofort da, nicht erst nach dem nächsten Lauf
    expect(await stand()).toMatchObject({ status: "dropped", note: expect.stringMatching(/storniert/) });
    expect(await lauf()).toEqual({ sent: 0, dropped: 1, errors: [] });
    expect(u.sent).toHaveLength(0);
    expect(await stand()).toMatchObject({ status: "dropped", note: expect.stringMatching(/storniert/) });
    await expect(planen()).rejects.toThrow(/storniert/);
  });

  it("sendet eine korrigierte Rechnung nicht und nennt die Korrektur; deren Entwurf ändert noch nichts, das spätere Storno geht vor", async () => {
    await planen();
    const korrektur = await u.rechnungen.createCorrection(actor, u.rechnung.id, "2026-05-11");
    expect(await stand()).toMatchObject({ status: "planned" });
    const { draftInputOf } = await import("./external-reference.ts");
    const { invoice, lines: rows } = (await u.rechnungen.getInvoice(korrektur.id))!;
    const input = draftInputOf(invoice, rows);
    await u.rechnungen.updateDraft(actor, korrektur.id, { ...input, lines: [{ ...input.lines[0]!, unitPrice: -20_000 }] });
    const { number } = await u.rechnungen.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    const entfallen = { status: "dropped", note: `Die Rechnung ist korrigiert mit ${number}.` };
    expect(await stand()).toMatchObject(entfallen);
    expect(await lauf()).toEqual({ sent: 0, dropped: 1, errors: [] });
    expect(await stand()).toMatchObject(entfallen);
    await expect(planen()).rejects.toThrow(entfallen.note);
    expect(await u.rechnungen.scheduleDraft(u.rechnung, jetzt)).toBeNull();

    // Die Korrektur selbst lässt sich planen
    await planen({ kind: "rechnung", id: korrektur.id });
    expect(await lauf()).toEqual({ sent: 1, dropped: 0, errors: [] });
    expect(u.sent[0]!.attachments!.map((a) => a.filename)).toEqual([expect.stringContaining(number!)]);

    await u.rechnungen.cancelInvoice(actor, u.rechnung.id, "2026-05-12");
    await expect(planen()).rejects.toThrow(/storniert mit/);
  });

  it("Nachfassen (#4052) ist eine weitere E-Mail: Der geplante Versand des Angebots bleibt und geht zum Termin hinaus", async () => {
    const doc = await angebot();
    await planen(doc);
    const geplant = await stand(doc);
    const nachfassen = () => u.rechnungen.sendQuoteReminderMail(actor, doc.id, { ...nachricht, subject: "Kurze Frage" }, "2026-05-11");
    u.beimSenden = postfachVoll;
    expect(await nachfassen()).toMatchObject({ ok: false });
    expect(await stand(doc)).toEqual(geplant);
    u.beimSenden = async () => {};
    expect(await nachfassen()).toMatchObject({ ok: true });
    expect(await stand(doc)).toEqual(geplant);
    expect(await lauf()).toEqual({ sent: 1, dropped: 0, errors: [] });
    expect(u.sent.map((s) => s.subject)).toEqual(["Kurze Frage", "Ihre Rechnung"]);
  });

  it("eine Übersicht offener Rechnungen (#4060) lässt den geplanten Versand stehen, auch mit der Rechnung im Anhang; bleibt die Antwort aus, ist sie ungeklärt", async () => {
    await planen();
    const geplant = await stand();
    const heute = "2026-05-11";
    const { stand: angezeigt } = await u.rechnungen.offeneRechnungenMailDraft(u.contactId, "", heute);
    const uebersicht = { ...nachricht, subject: "Offene Rechnungen", attachmentIds: [u.rechnung.id], stand: angezeigt };
    const senden = () => u.rechnungen.sendOffeneRechnungenMail(actor, u.contactId, uebersicht, heute);
    u.beimSenden = async () => {
      throw Object.assign(new Error("Timeout"), { code: "ETIMEDOUT", timeoutType: "SOCKET_TIMEOUT", command: "CONN" });
    };
    expect(await senden()).toMatchObject({ ok: false, unresolved: true, error: expect.stringMatching(/Timeout.*trotzdem/) });
    u.beimSenden = async () => {};
    expect(await senden()).toMatchObject({ ok: true });
    expect(u.sent[0]!.attachments).toHaveLength(2);
    expect(await stand()).toEqual(geplant);
    expect(await lauf()).toEqual({ sent: 1, dropped: 0, errors: [] });
    expect(u.sent.map((s) => s.subject)).toEqual(["Offene Rechnungen", "Ihre Rechnung"]);
  });

  it("sagt am Beleg und im Formular, wenn dieser Server Geplantes nicht sendet (HABEN_SCHEDULER=off)", async () => {
    vi.stubEnv("HABEN_SCHEDULER", "off");
    expect(await u.rechnungen.scheduleDraft(u.rechnung, jetzt)).toMatchObject({ planned: null, schedulerOff: true });
    // Sperren wäre falsch: Auf derselben Datenbank kann eine andere Instanz senden
    await planen();
    expect(await stand()).toMatchObject({ status: "planned", schedulerOff: true });
  });

  it("sendet ein ersetztes, angenommenes oder abgelehntes Angebot nicht", async () => {
    const [ersetzt, angenommen, abgelehnt] = [await angebot(), await angebot(), await angebot()];
    for (const doc of [ersetzt, angenommen, abgelehnt]) await planen(doc);
    await u.rechnungen.finalizeQuote(actor, (await u.rechnungen.copyQuote(actor, ersetzt.id, "2026-05-11", true)).id);
    await u.rechnungen.setQuoteDecision(actor, angenommen.id, "angenommen");
    await u.rechnungen.setQuoteDecision(actor, abgelehnt.id, "abgelehnt");
    expect(await lauf()).toEqual({ sent: 0, dropped: 3, errors: [] });
    expect(u.sent).toHaveLength(0);
    expect((await stand(ersetzt))!.note).toMatch(/ersetzt/i);
    expect((await stand(angenommen))!.note).toMatch(/angenommen/);
    expect((await stand(abgelehnt))!.note).toMatch(/abgelehnt/);
  });

  it("entfällt mit dem Versand von Hand; scheitert der, bleibt der Termin", async () => {
    await planen();
    u.beimSenden = postfachVoll;
    expect(await u.rechnungen.sendInvoiceMail(actor, u.rechnung.id, nachricht)).toMatchObject({ ok: false });
    expect(await stand()).toMatchObject({ status: "planned", label: "12.05., 8 Uhr" });

    u.beimSenden = async () => {
      // Kommt der Termin mitten im Versand von Hand, sendet der Lauf nicht auch noch
      expect(await lauf()).toEqual({ sent: 0, dropped: 0, errors: [] });
    };
    await u.rechnungen.sendInvoiceMail(actor, u.rechnung.id, nachricht);
    expect(await stand()).toMatchObject({ status: "dropped", note: expect.stringMatching(/^Schon vorher gesendet/) });
    await lauf();
    expect(u.sent).toHaveLength(1);

    const doc = await angebot();
    await planen(doc);
    u.beimSenden = async () => {};
    await u.rechnungen.sendQuoteMail(actor, doc.id, nachricht);
    await lauf();
    expect(u.sent).toHaveLength(2);
  });

  it("holt den Versand bis einen Tag nach dem Termin nach, danach meldet Haben ihn", async () => {
    const doc = await angebot();
    await planen(doc);
    await lauf(spaeter(24));
    expect(u.sent).toHaveLength(1);

    await planen();
    expect((await lauf(new Date(spaeter(24).getTime() + 1000))).errors).toHaveLength(1);
    expect(u.sent).toHaveLength(1);
    expect(await stand()).toMatchObject({ status: "failed", note: expect.stringMatching(/nicht gelaufen/) });
    expect(await u.rechnungen.failedScheduledMails(jetzt)).toEqual([
      {
        ...u.rechnung,
        number: "2026-001",
        customer: "Nordwerk Software GmbH",
        label: "12.05., 8 Uhr",
        unresolved: false,
        note: expect.stringMatching(/nicht gelaufen/),
      },
    ]);

    // Neu geplant ist die Meldung weg, und der neue Termin gilt
    await planen(u.rechnung, { date: "2026-05-15", hour: 9 });
    expect(await u.rechnungen.failedScheduledMails()).toEqual([]);
    await lauf(berlinInstant("2026-05-15", 9)!);
    expect(u.sent).toHaveLength(2);
  });

  it("meldet einen gescheiterten Versand, wiederholt ihn nicht von selbst und vergisst ihn nach dem Versand von Hand oder Verwerfen", async () => {
    const doc = await angebot();
    await planen();
    await planen(doc);
    u.beimSenden = postfachVoll;
    expect((await lauf()).errors).toHaveLength(2);
    u.beimSenden = async () => {};
    await lauf(spaeter(1));
    expect(u.sent).toHaveLength(0);
    expect((await u.rechnungen.failedScheduledMails()).map((m) => m.note)).toEqual(["Postfach voll", "Postfach voll"]);

    await u.rechnungen.sendInvoiceMail(actor, u.rechnung.id, nachricht);
    await u.rechnungen.cancelScheduledMail(actor, doc);
    expect(await u.rechnungen.failedScheduledMails()).toEqual([]);
    expect(await stand(doc)).toBeNull();
  });

  it("sendet nach einem Absturz mitten im Versand nicht noch einmal, sondern meldet ihn als ungeklärt", async () => {
    await planen();
    await u.sql`update scheduled_mails set status = 'sending', updated_at = ${faellig.toISOString()}`;
    // Ein anderer Lauf könnte noch senden
    await lauf(new Date(faellig.getTime() + 60_000));
    expect(await stand()).toMatchObject({ status: "sending" });
    expect((await lauf(spaeter(1))).errors).toHaveLength(1);
    expect(u.sent).toHaveLength(0);
    expect(await stand()).toMatchObject({ status: "unresolved", note: expect.stringMatching(/unterbrochen/) });
  });

  it("schlägt den nächsten Werktag um 8 Uhr vor, nach dem Bundesland der Firma; nach einem gescheiterten ist keiner vorgewählt", async () => {
    // Fronleichnam (4. Juni 2026) ist in Bayern Feiertag, in Hamburg nicht
    const mittwoch = new Date("2026-06-03T10:00:00Z");
    expect(await u.rechnungen.scheduleDraft(u.rechnung, mittwoch))?.toEqual({
      suggestion: { date: "2026-06-05", hour: 8 },
      schedulerOff: false,
      planned: null,
    });
    await u.sql`update company set bundesland = 'HH'`;
    expect((await u.rechnungen.scheduleDraft(u.rechnung, mittwoch))?.suggestion).toEqual({ date: "2026-06-04", hour: 8 });

    await planen();
    await lauf(spaeter(25));
    expect((await u.rechnungen.scheduleDraft(u.rechnung, mittwoch))?.planned).toMatchObject({ time: null, subject: "Ihre Rechnung" });
  });

  it("bietet keinen Termin an, wenn das Dokument storniert oder das Angebot beantwortet ist", async () => {
    const offen = await angebot();
    expect(await u.rechnungen.scheduleDraft(offen, jetzt)).toMatchObject({ planned: null });
    await u.rechnungen.setQuoteDecision(actor, offen.id, "angenommen");
    expect(await u.rechnungen.scheduleDraft(offen, jetzt)).toBeNull();
    await u.rechnungen.cancelInvoice(actor, u.rechnung.id, "2026-05-12");
    expect(await u.rechnungen.scheduleDraft(u.rechnung, jetzt)).toBeNull();
  });

  it("nimmt nur festgeschriebene Dokumente, einen Termin in der Zukunft und eigene Anhänge an", async () => {
    await expect(planen(u.rechnung, { date: "2026-05-11", hour: 8 })).rejects.toThrow(/Zukunft/);
    await expect(u.rechnungen.planMail(actor, u.rechnung, { ...nachricht, attachmentIds: [crypto.randomUUID()] }, termin, jetzt)).rejects.toThrow(/Anhang/);
    const entwurf = await u.rechnungen.createQuoteDraft(actor, {
      contactId: u.contactId,
      issueDate: "2026-05-01",
      validUntil: "2026-05-31",
      serviceFrom: null,
      serviceTo: null,
      note: "",
      lines,
    });
    await expect(planen({ kind: "angebot", id: entwurf.id })).rejects.toThrow(/festgeschriebene/);
    await expect(planen({ kind: "rechnung", id: crypto.randomUUID() })).rejects.toThrow(/nicht gefunden/);
    await expect(u.rechnungen.cancelScheduledMail(actor, u.rechnung)).rejects.toThrow(/kein Versand geplant/);
    expect(await u.sql`select id from scheduled_mails`).toHaveLength(0);
  });

  it("schreibt Planen und Abbrechen dem Nutzer zu, den Versand dem Hintergrundlauf", async () => {
    await planen();
    await lauf();
    const zeilen = await u.sql<{ actor: string; status: string }[]>`
      select actor, new_value->>'status' as status from audit_log where table_name = 'scheduled_mails' and row_id = (select id::text from scheduled_mails) order by seq`;
    expect(zeilen.map((z) => [z.actor, z.status])).toEqual([
      [actor, "planned"],
      ["system:geplanter-versand", "sending"],
      ["system:geplanter-versand", "sent"],
    ]);
  });
});
