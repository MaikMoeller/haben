import { afterEach, describe, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { actor, faellig, jetzt, lines, nachricht, postfachVoll, spaeter, termin, versandUmgebung } from "./test-geplanter-versand.ts";

/* Geplanter Versand (#4062): was mittendrin dazwischenkommt. Der Mailserver kann die Nachricht schon haben, wenn danach etwas scheitert */
describe.skipIf(!testDatabaseUrl)("Geplanter Versand: Ausfälle und Überschneidungen (Postgres)", () => {
  const { u, planen, lauf, stand, angebot } = versandUmgebung({ mailTransport: () => import("../mail/mail.ts"), umsatzStand: kleinunternehmerStand });
  const vonHand = (extra = {}) => u.rechnungen.sendInvoiceMail(actor, u.rechnung.id, { ...nachricht, ...extra });
  const protokollScheitert = () => u.sql`alter table mail_log add constraint ausfall_protokoll check (false) not valid`;

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await u.sql`alter table mail_log drop constraint if exists ausfall_protokoll`;
    await u.sql`alter table scheduled_mails drop constraint if exists ausfall_vermerk`;
  });

  it("während ein Lauf sendet auf später verschoben, geht die zweite E-Mail nicht sofort hinaus", async () => {
    const doc = await angebot();
    await planen();
    await planen(doc);
    u.beimSenden = async () => {
      u.beimSenden = async () => {};
      await u.rechnungen.planMail(actor, doc, { ...nachricht, subject: "Verschoben" }, { date: "2026-05-20", hour: 14 }, jetzt);
    };
    await lauf();
    expect(u.sent.map((s) => s.subject)).toEqual(["Ihre Rechnung"]);
    expect(await stand(doc)).toMatchObject({ status: "planned", label: "20.05., 14 Uhr" });
  });

  it("während ein Lauf sendet abgebrochen, storniert oder von Hand gesendet, geht keine der übrigen doppelt oder trotzdem hinaus", async () => {
    const [erste, abgebrochen, gesendet] = [await angebot(), await angebot(), await angebot()];
    for (const doc of [erste, abgebrochen, gesendet, u.rechnung]) await planen(doc);
    u.beimSenden = async () => {
      u.beimSenden = async () => {};
      await u.rechnungen.cancelScheduledMail(actor, abgebrochen);
      await u.rechnungen.cancelInvoice(actor, u.rechnung.id, "2026-05-12");
      await u.rechnungen.sendQuoteMail(actor, gesendet.id, { ...nachricht, subject: "Von Hand" });
    };
    expect(await lauf()).toEqual({ sent: 1, dropped: 1, errors: [] });
    expect(u.sent.map((s) => s.subject).sort()).toEqual(["Ihre Rechnung", "Von Hand"]);
  });

  it("während ein Lauf sendet storniert und gerade von Hand gesendet, trägt der Lauf den zweiten nicht als entfallen ein", async () => {
    const zuerst = await angebot();
    await planen(zuerst);
    await planen(u.rechnung, { date: "2026-05-20", hour: 14 });
    let weiter = () => {};
    let versand: Promise<unknown> | undefined;
    u.beimSenden = async () => {
      await u.rechnungen.cancelInvoice(actor, u.rechnung.id, "2026-05-12");
      const begonnen = new Promise<void>((begonnen) => {
        u.beimSenden = () => {
          begonnen();
          return new Promise<void>((resolve) => {
            weiter = resolve;
          });
        };
      });
      versand = vonHand();
      await begonnen;
    };
    expect(await lauf()).toEqual({ sent: 1, dropped: 0, errors: [] });
    expect(await stand()).toMatchObject({ status: "sending" });
    weiter();
    await versand;
    expect(await stand()).toMatchObject({ status: "dropped", note: "Schon vorher gesendet." });
  });

  it("von Hand gesendet, aber das Protokoll scheitert: Der Termin sendet nicht noch einmal, und Haben meldet den Versand als ungeklärt", async () => {
    await planen();
    await protokollScheitert();
    await expect(vonHand()).rejects.toThrow();
    await u.sql`alter table mail_log drop constraint ausfall_protokoll`;
    await lauf();
    expect(u.sent).toHaveLength(1);
    expect(await stand()).toMatchObject({ status: "unresolved", note: expect.stringMatching(/ungeklärt/) });
  });

  it("von Hand gesendet und protokolliert, aber der Vermerk am Termin scheitert: Der Termin sendet nicht noch einmal", async () => {
    await planen();
    await u.sql`alter table scheduled_mails add constraint ausfall_vermerk check (status <> 'dropped') not valid`;
    await expect(vonHand()).rejects.toThrow();
    expect((await u.rechnungen.mailsForInvoice(u.rechnung.id)).map((m) => m.ok)).toEqual([true]);
    await u.sql`alter table scheduled_mails drop constraint ausfall_vermerk`;
    await lauf();
    expect(u.sent).toHaveLength(1);
  });

  it("zum Termin gesendet, aber das Protokoll scheitert: Haben meldet den Versand als ungeklärt, nicht als gescheitert", async () => {
    await planen();
    await protokollScheitert();
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await lauf()).errors).toHaveLength(1);
    expect(u.sent).toHaveLength(1);
    expect(await u.rechnungen.failedScheduledMails()).toEqual([expect.objectContaining({ unresolved: true, note: expect.stringMatching(/ungeklärt/) })]);
  });

  it("dauert ein Lauf länger als 15 Minuten, hält ein zweiter die gerade begonnene E-Mail nicht für unterbrochen", async () => {
    const doc = await angebot();
    await planen();
    await planen(doc);
    vi.useFakeTimers({ toFake: ["Date"], now: faellig });
    let zweiter: { errors: string[] } | undefined;
    u.beimSenden = async () => {
      vi.setSystemTime(new Date(faellig.getTime() + 16 * 60_000));
      u.beimSenden = async () => {
        zweiter = await u.rechnungen.runDueScheduledMails();
      };
    };
    await u.rechnungen.runDueScheduledMails();
    expect(u.sent).toHaveLength(2);
    expect(zweiter).toEqual({ sent: 0, dropped: 0, errors: [] });
    expect(await u.rechnungen.failedScheduledMails()).toEqual([]);
  });

  it("nach einem gescheiterten Termin von Hand gesendet, ist die Meldung weg; scheitert auch das, bleibt sie stehen", async () => {
    await planen();
    u.beimSenden = postfachVoll;
    await lauf();
    await vonHand();
    expect(await stand()).toMatchObject({ status: "failed", note: "Postfach voll" });
    u.beimSenden = async () => {};
    await lauf(spaeter(1));
    expect(u.sent).toHaveLength(0);
    await vonHand();
    // Kein Vermerk „Schon vorher gesendet“: Beide Versuche stehen im Protokoll
    expect(await stand()).toBeNull();
  });

  it("bricht der Versand von Hand vor dem Senden ab, bleibt der Termin", async () => {
    await planen();
    await expect(vonHand({ attachmentIds: [crypto.randomUUID()] })).rejects.toThrow(/Anhang/);
    expect(await stand()).toMatchObject({ status: "planned" });
  });

  it("eine gescheiterte E-Mail zu einer danach stornierten Rechnung steht nicht mehr unter „Zu erledigen“", async () => {
    await planen();
    u.beimSenden = postfachVoll;
    await lauf();
    expect(await u.rechnungen.failedScheduledMails()).toHaveLength(1);
    await u.rechnungen.cancelInvoice(actor, u.rechnung.id, "2026-05-12");
    await lauf(spaeter(1));
    expect(await u.rechnungen.failedScheduledMails()).toEqual([]);
  });

  it("gleichzeitige Klicks auf Planen legen einen Eintrag an", async () => {
    await Promise.all(Array.from({ length: 8 }, () => planen()));
    expect(await u.sql`select id from scheduled_mails`).toHaveLength(1);
  });

  it("gewählte Anhänge und die Kopie an den Ansprechpartner gehen zum Termin mit", async () => {
    const { createContactPerson } = await import("../stammdaten/contact-persons.ts");
    const { addPostInvoiceAttachment } = await import("./attachments.ts");
    const contactPersonId = await createContactPerson(actor, u.contactId, { name: "Mara Beispiel", email: "mara@nordwerk.example", telefon: "", funktion: "" });
    const draft = await u.rechnungen.createDraft(actor, {
      contactId: u.contactId,
      contactPersonId,
      issueDate: "2026-05-11",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines,
    });
    const { id } = await u.rechnungen.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    const bytes = new TextEncoder().encode("%PDF-1.4\n% Stundenzettel\n%%EOF\n");
    const { id: anhang } = await addPostInvoiceAttachment(actor, id, { bytes, filename: "stundenzettel.pdf" });
    await u.rechnungen.planMail(actor, { kind: "rechnung", id }, { ...nachricht, ansprechpartnerCopy: true, attachmentIds: [anhang] }, termin, jetzt);
    await lauf();
    expect(u.sent[0]!.cc).toBe("mara@nordwerk.example");
    expect(u.sent[0]!.attachments!.map((a) => a.filename)).toContain("stundenzettel.pdf");
  });

  it("passen Art und ID nicht zusammen, lässt sich weder planen noch abbrechen noch lesen", async () => {
    await planen();
    const falsch = { kind: "angebot" as const, id: u.rechnung.id };
    await expect(planen(falsch)).rejects.toThrow(/nicht gefunden/);
    await expect(u.rechnungen.cancelScheduledMail(actor, falsch)).rejects.toThrow(/kein Versand geplant/);
    expect((await u.rechnungen.scheduleDraft(falsch, jetzt))?.planned ?? null).toBeNull();
    expect(await stand()).toMatchObject({ status: "planned" });
  });
});
