import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { loadCompany } from "../modules/stammdaten/index.ts";
import { elsterClient, elsterMode, loadActiveCertificate, SPERRE, starteAuftrag, unklareUebermittlungen } from "../modules/elster/index.ts";
import { env } from "../env.ts";
import {
  bankChangeIssues,
  bankChangeSchema,
  listMessages,
  messageIssues,
  messageSchema,
  prepaymentBasisFor,
  sendBankChange,
  sendMessage,
} from "../modules/finanzamt/index.ts";
import { authMiddleware } from "../middleware.ts";
import {
  autoFetchStatus,
  disableAutoFetch,
  enableAutoFetch,
  erledigtVermerken,
  fetchPostfach,
  lastPostfachRequest,
  letzteEstVorauszahlung,
  listPostfachDocuments,
  pendingConfirmations,
} from "../modules/finanzamt/index.ts";
import { today } from "../today.ts";
import { ownAccounts } from "../modules/bank/index.ts";

export const getFinanzamt = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => {
    const company = await loadCompany();
    const [basis, messages, certificate, documents, lastFetch, pendingTest, pendingLive, autoFetch, accounts, letzteVorauszahlung] = await Promise.all([
      prepaymentBasisFor(company.rechtsform, today()),
      listMessages(),
      loadActiveCertificate(),
      listPostfachDocuments(),
      lastPostfachRequest(),
      pendingConfirmations(true),
      pendingConfirmations(false),
      autoFetchStatus(),
      ownAccounts(),
      letzteEstVorauszahlung(company, today()),
    ]);
    // Steuerkonto: dort zieht das Finanzamt ein und zahlt Erstattungen aus, deshalb Vorschlag für „Bankverbindung ändern“
    const taxAccount = accounts.find((a) => a.purpose === "steuer");
    return {
      /** Sendungen je Thema, deren Ausgang der Nutzer klären muss (#2941) */
      unklar: await unklareUebermittlungen({
        nachricht: SPERRE.nachricht("nachricht"),
        vorauszahlung: SPERRE.nachricht("vorauszahlung"),
        bankverbindung: SPERRE.nachricht("bankverbindung"),
      }),
      company: { name: company.name, finanzamt: company.finanzamt, steuernummer: company.steuernummer, iban: company.iban },
      taxAccount: taxAccount ? { name: taxAccount.name, iban: taxAccount.iban } : null,
      // Alle gepflegten Konten mit Name und Zweck: die Bankverbindung beim Finanzamt wird daraus gewaehlt,
      // nicht abgetippt. Ein Konto ohne IBAN (Verrechnungskonto eines Zahlungsdienstleisters) und eine Kreditkarte fehlen in der Auswahl.
      konten: accounts.filter((a) => a.iban && a.purpose !== "kreditkarte").map((a) => ({ id: a.id, name: a.name, iban: a.iban!, zweck: a.purpose })),
      person: company.taxpayer.a ? { vorname: company.taxpayer.a.vorname, name: company.taxpayer.a.name } : null,
      issues: messageIssues(company),
      bankIssues: bankChangeIssues(company),
      documents,
      lastFetch,
      pendingConfirmations: { test: pendingTest.length, live: pendingLive.length },
      autoFetch,
      basis,
      /** Zuletzt zugeordnete Einkommensteuer-Vorauszahlung, Vorschlag für „Bisherige Vorauszahlung je Quartal“ (#1629) */
      letzteVorauszahlung,
      // Der Haken „Keine Einkommensteuer-Vorauszahlungen festgesetzt“ steuert den Hinweis im Reiter (#1287)
      keineVorauszahlungen: company.taxpayer.keineVorauszahlungen ?? false,
      messages,
      certificate: certificate ? { filename: certificate.filename } : null,
      mode: elsterMode(),
      herstellerIdConfigured: Boolean(env().ELSTER_HERSTELLER_ID) && elsterMode() === "eric",
    };
  });

export const sendFinanzamtMessage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(messageSchema.and(z.object({ kind: z.enum(["validate", "test", "send"]), pin: z.string().max(64).optional() })))
  .handler(({ data, context }) => {
    // sendMessage liest die Nachricht selbst mit messageSchema; kind und pin fallen dabei weg
    const { kind, pin, ...nachricht } = data;
    return starteAuftrag({
      schluessel: `nachricht.${JSON.stringify(nachricht)}`,
      vorgang: kind,
      actor: context.user.id,
      arbeit: async () => {
        const result = await sendMessage(context.user.id, data, elsterClient(), { kind, pin, herstellerId: env().ELSTER_HERSTELLER_ID });
        return { ok: result.ok, code: result.code, message: result.message, transferTicket: result.transferTicket ?? null };
      },
    });
  });

export const sendFinanzamtBankChange = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(bankChangeSchema.extend({ kind: z.enum(["validate", "test", "send"]), pin: z.string().max(64).optional() }))
  .handler(({ data, context }) => {
    const { kind, pin, ...input } = data;
    return starteAuftrag({
      schluessel: `bankverbindung.${JSON.stringify(input)}`,
      vorgang: kind,
      actor: context.user.id,
      arbeit: async () => {
        const result = await sendBankChange(context.user.id, input, elsterClient(), { kind, pin, herstellerId: env().ELSTER_HERSTELLER_ID });
        return { ok: result.ok, code: result.code, message: result.message, transferTicket: result.transferTicket ?? null };
      },
    });
  });

export const fetchFinanzamtPostfach = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ kind: z.enum(["test", "send"]), pin: z.string().min(1).max(64) }))
  .handler(({ data, context }) =>
    starteAuftrag({
      schluessel: `postfach.${data.kind}`,
      vorgang: "fetch",
      actor: context.user.id,
      arbeit: () => fetchPostfach(context.user.id, elsterClient(), { ...data, herstellerId: env().ELSTER_HERSTELLER_ID }),
    }),
  );

export const enablePostfachAutoFetch = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ pin: z.string().min(1).max(64) }))
  .handler(({ data, context }) =>
    starteAuftrag({
      schluessel: "postfach.auto",
      vorgang: "fetch",
      actor: context.user.id,
      arbeit: () => enableAutoFetch(context.user.id, elsterClient(), data.pin, env().ELSTER_HERSTELLER_ID),
    }),
  );

export const disablePostfachAutoFetch = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await disableAutoFetch(context.user.id);
    return { ok: true };
  });

/**
 * Bescheid als geprüft abhaken oder wieder öffnen (#1819). Der Vermerk ist ein Ereignis, kein Zustandsfeld: `postfach_documents`
 * bleibt unverändert, und im Audit-Log steht, wer wann abgehakt hat.
 */
export const markPostfachDocument = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.string().uuid(), art: z.enum(["geprueft", "wieder_offen"]) }))
  .handler(async ({ data, context }) => erledigtVermerken(data.id, data.art, context.user.id));
