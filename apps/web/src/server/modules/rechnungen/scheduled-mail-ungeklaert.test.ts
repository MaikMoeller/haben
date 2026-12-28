import { berlinInstant } from "@haben/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { removeFile } from "../../storage.ts";
import { testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import type { MailDocument } from "./scheduled-mail.ts";
import { actor, faellig, jetzt, nachricht, postfachVoll, spaeter, termin, versandUmgebung } from "./test-geplanter-versand.ts";

/* Geplanter Versand (#4062): was Haben über den Ausgang weiß. Ungeklärt ist nur, was der Mailserver schon haben kann */
describe.skipIf(!testDatabaseUrl)("Geplanter Versand: gescheitert oder ungeklärt (Postgres)", () => {
  const { u, planen, lauf, stand, angebot } = versandUmgebung({ mailTransport: () => import("../mail/mail.ts"), umsatzStand: kleinunternehmerStand });
  const vonHand = () => u.rechnungen.sendInvoiceMail(actor, u.rechnung.id, nachricht);
  /** Der offene Eintrag, wie ihn die Seite gerade zeigt */
  const gezeigt = async (doc: MailDocument = u.rechnung) => {
    const eintrag = (await stand(doc))!;
    return { id: eintrag.id, unresolved: eintrag.status === "unresolved" };
  };
  const angenommen: string[] = [];
  /** Der Mailserver nimmt die Nachricht an, seine Antwort kommt nicht mehr: So meldet nodemailer das */
  const antwortBleibtAus = async () => {
    angenommen.push("x");
    throw Object.assign(new Error("Timeout"), { code: "ETIMEDOUT", timeoutType: "SOCKET_TIMEOUT", command: "CONN" });
  };
  const ungeklaert = async (doc = u.rechnung) => {
    await planen(doc);
    u.beimSenden = antwortBleibtAus;
    await lauf();
    u.beimSenden = async () => {};
    expect(await stand(doc)).toMatchObject({ status: "unresolved" });
  };

  afterEach(() => {
    angenommen.length = 0;
    vi.restoreAllMocks();
  });

  it("antwortet der Mailserver beim Versand von Hand nicht mehr, sendet der Termin nicht von selbst noch einmal", async () => {
    await planen();
    u.beimSenden = antwortBleibtAus;
    expect(await vonHand()).toMatchObject({ ok: false, unresolved: true, error: expect.stringMatching(/Timeout.*trotzdem/) });
    u.beimSenden = async () => {};
    await lauf();
    expect(angenommen.length + u.sent.length).toBe(1);
    expect(await stand()).toMatchObject({ status: "unresolved", note: expect.stringMatching(/ungeklärt/) });
  });

  it("antwortet er zum Termin nicht mehr, gilt der Versand als ungeklärt, nicht als gescheitert", async () => {
    await ungeklaert();
    expect(await u.rechnungen.failedScheduledMails()).toEqual([expect.objectContaining({ unresolved: true })]);
    await lauf(spaeter(1));
    expect(angenommen.length + u.sent.length).toBe(1);
  });

  it("ein ungeklärter Versand bleibt auch nach dem Storno ungeklärt", async () => {
    await ungeklaert();
    await u.rechnungen.cancelInvoice(actor, u.rechnung.id, "2026-05-12");
    expect(await stand()).toMatchObject({ status: "unresolved", note: expect.stringMatching(/ungeklärt/) });
    expect(await lauf(spaeter(2))).toEqual({ sent: 0, dropped: 0, errors: [] });
    expect(await u.rechnungen.failedScheduledMails()).toHaveLength(1);
  });

  it("ein gescheiterter entfällt mit dem Storno sofort, nicht erst mit dem nächsten Lauf", async () => {
    await planen();
    u.beimSenden = postfachVoll;
    await lauf();
    await u.rechnungen.cancelInvoice(actor, u.rechnung.id, "2026-05-12");
    expect(await stand()).toMatchObject({ status: "dropped", note: expect.stringMatching(/storniert/) });
  });

  it("entfällt ein gescheiterter, steht er auch ohne weiteren Lauf nicht mehr unter „Zu erledigen“ (HABEN_SCHEDULER=off)", async () => {
    const [ersetzt, beantwortet, offen] = [await angebot(), await angebot(), await angebot()];
    for (const doc of [u.rechnung, ersetzt, beantwortet, offen]) await planen(doc);
    u.beimSenden = postfachVoll;
    await lauf();
    expect(await u.rechnungen.failedScheduledMails()).toHaveLength(4);
    await u.rechnungen.cancelInvoice(actor, u.rechnung.id, "2026-05-12");
    await u.rechnungen.finalizeQuote(actor, (await u.rechnungen.copyQuote(actor, ersetzt.id, "2026-05-12", true)).id);
    await u.rechnungen.setQuoteDecision(actor, beantwortet.id, "angenommen");
    // Am Dokument steht schon der Vermerk ohne „Meldung verwerfen“; eine Meldung in der Übersicht ließe sich dort nicht erledigen
    expect(await u.rechnungen.failedScheduledMails()).toEqual([expect.objectContaining({ ...offen, note: "Postfach voll" })]);
  });

  it("fehlt das PDF im Speicher, ging nichts hinaus: gescheitert, und von Hand bleibt der Termin", async () => {
    await planen();
    const [row] = await u.sql<{ pdf_sha256: string }[]>`select pdf_sha256 from invoices where id = ${u.rechnung.id}`;
    await removeFile(row!.pdf_sha256);
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(vonHand()).rejects.toThrow();
    expect(await stand()).toMatchObject({ status: "planned" });
    await lauf();
    expect(u.sent).toHaveLength(0);
    expect(await stand()).toMatchObject({ status: "failed", note: expect.stringMatching(/Server-Log/) });
  });

  it("ungeklärt lässt sich neu planen, von Hand senden und verwerfen", async () => {
    await ungeklaert();
    await u.rechnungen.planMail(actor, u.rechnung, nachricht, { date: "2026-05-15", hour: 9, seen: await gezeigt() }, jetzt);
    expect(await stand()).toMatchObject({ status: "planned", note: null });
    expect(await u.sql`select id from scheduled_mails`).toHaveLength(1);

    const gesendet = await angebot();
    await ungeklaert(gesendet);
    await u.rechnungen.sendQuoteMail(actor, gesendet.id, nachricht, await gezeigt(gesendet));
    expect(await stand(gesendet)).toBeNull();

    const verworfen = await angebot();
    await ungeklaert(verworfen);
    await u.rechnungen.cancelScheduledMail(actor, verworfen, await gezeigt(verworfen));
    expect(await stand(verworfen)).toBeNull();

    await lauf(berlinInstant("2026-05-15", 9)!);
    expect(u.sent).toHaveLength(2);
    expect(await u.rechnungen.failedScheduledMails()).toEqual([]);
  });

  it("weder die Meldung des Laufs noch das Server-Log nennt die Adresse des Kunden", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await planen();
    u.beimSenden = async () => {
      throw new Error(`550 5.1.1 <${nachricht.to}>: Recipient address rejected`);
    };
    const abgelehnt = await lauf();
    expect(abgelehnt.errors).toHaveLength(1);

    const doc = await angebot();
    await planen(doc, termin);
    u.beimSenden = async () => {};
    await u.sql`alter table mail_log add constraint ausfall_protokoll check (false) not valid`;
    const ohneProtokoll = await lauf(spaeter(1));
    await u.sql`alter table mail_log drop constraint ausfall_protokoll`;
    expect(ohneProtokoll.errors).toHaveLength(1);
    expect(log).toHaveBeenCalled();
    expect(JSON.stringify([...abgelehnt.errors, ...ohneProtokoll.errors, ...log.mock.calls.map((c) => c.map(String))])).not.toContain("@");
    // Am Beleg steht die Antwort des Mailservers
    expect((await stand())?.note).toContain("Recipient address rejected");
  });

  describe("Seite offen, während der Termin sendet", () => {
    it("weder Verschieben noch „Jetzt senden“ schickt eine zweite E-Mail", async () => {
      await planen();
      const seen = await gezeigt();
      await lauf();
      expect(u.sent).toHaveLength(1);
      const kurzDanach = new Date(faellig.getTime() + 120_000);
      await expect(u.rechnungen.planMail(actor, u.rechnung, nachricht, { date: "2026-05-12", hour: 10, seen }, kurzDanach)).rejects.toThrow(/schon gesendet/);
      await expect(u.rechnungen.sendInvoiceMail(actor, u.rechnung.id, nachricht, seen)).rejects.toThrow(/schon gesendet/);
      await lauf(berlinInstant("2026-05-12", 10)!);
      expect(u.sent).toHaveLength(1);
      // Neu geladen lässt sich bewusst noch einmal senden
      await vonHand();
      expect(u.sent).toHaveLength(2);
    });

    it("beim Angebot ebenso; solange er offen ist, ändert und sendet das Formular wie bisher", async () => {
      const doc = await angebot();
      await planen(doc);
      const seen = await gezeigt(doc);
      await u.rechnungen.planMail(actor, doc, nachricht, { date: "2026-05-12", hour: 10, seen }, jetzt);
      expect(await stand(doc)).toMatchObject({ label: "12.05., 10 Uhr" });
      await u.rechnungen.sendQuoteMail(actor, doc.id, nachricht, seen);
      await expect(u.rechnungen.sendQuoteMail(actor, doc.id, nachricht, seen)).rejects.toThrow(/schon gesendet/);
      expect(u.sent).toHaveLength(1);
    });

    it("ist inzwischen ungeklärt, ob sie hinausging, warnt Haben zuerst: kein Senden, Verschieben oder Abbrechen", async () => {
      await planen();
      const seen = await gezeigt();
      u.beimSenden = antwortBleibtAus;
      await lauf();
      u.beimSenden = async () => {};
      const kurzDanach = new Date(faellig.getTime() + 120_000);
      for (const aktion of [
        () => u.rechnungen.sendInvoiceMail(actor, u.rechnung.id, nachricht, seen),
        () => u.rechnungen.planMail(actor, u.rechnung, nachricht, { date: "2026-05-12", hour: 10, seen }, kurzDanach),
        () => u.rechnungen.cancelScheduledMail(actor, u.rechnung, seen),
      ])
        await expect(aktion()).rejects.toThrow(/inzwischen ungeklärt/);
      expect(await stand()).toMatchObject({ status: "unresolved" });
      expect(u.sent).toHaveLength(0);
      // Eine Seite, auf der noch gar nichts geplant war, kennt die Warnung ebenso wenig
      await expect(vonHand()).rejects.toThrow(/inzwischen ungeklärt/);
      // Neu geladen steht die Warnung am Beleg; dann gilt die Entscheidung
      await u.rechnungen.sendInvoiceMail(actor, u.rechnung.id, nachricht, await gezeigt());
      expect(u.sent).toHaveLength(1);
    });

    it("„Versand zurücknehmen“ auf einer alten Seite meldet, dass sie schon hinausging", async () => {
      await planen();
      const seen = await gezeigt();
      await lauf();
      await expect(u.rechnungen.cancelScheduledMail(actor, u.rechnung, seen)).rejects.toThrow(/schon gesendet/);
    });
  });
});
