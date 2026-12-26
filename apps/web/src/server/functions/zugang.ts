import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { openInvitation } from "../anmeldung.ts";
import { openPasswordLink } from "../passwort-link.ts";
import { env } from "../env.ts";
import { requireFreshLogin } from "../frische-anmeldung.ts";
import { archivJahre } from "../modules/archiv/index.ts";
import {
  allowPasswordLogin,
  changesSinceLastVisit,
  createInvitation,
  createPasswordLink,
  EINLADUNG_GUELTIG_STUNDEN,
  invitationInputSchema,
  listAccounts,
  listInvitations,
  listSsoAccounts,
  lockAccount,
  openPasswordLinks,
  PASSWORT_LINK_GUELTIG_STUNDEN,
  removeAccount,
  requireFreshForOwner,
  revokeInvitation,
  revokePasswordLink,
  unlockAccount,
} from "../modules/zugang/index.ts";
import { authMiddleware, readMiddleware } from "../middleware.ts";
import { ssoOnly } from "../sso-policy.ts";

/**
 * Standardmodus, Einstellungen → Sicherheit: Konten mit Rolle und letzter Anmeldung, Einladungen.
 * SSO-Modus, Einstellungen → Zugänge: nur die bisher per SSO angemeldeten Konten mit zuletzt bestätigter Rolle.
 */
export const getZugaenge = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => {
    if (ssoOnly()) return { mode: "sso" as const, ssoAccounts: await listSsoAccounts(env().OIDC_ISSUER!) };
    const [accounts, invitations, passwordLinks] = await Promise.all([listAccounts(), listInvitations(), openPasswordLinks()]);
    return {
      mode: "lokal" as const,
      accounts,
      invitations,
      passwordLinks,
      gueltigStunden: EINLADUNG_GUELTIG_STUNDEN,
      linkGueltigStunden: PASSWORT_LINK_GUELTIG_STUNDEN,
    };
  });

const baseUrl = () => env().BETTER_AUTH_URL.replace(/\/$/, "");

/** Neue Einladung mit ihrer Rolle; der Link kommt nur in dieser Antwort vor */
export const createInvitationFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(invitationInputSchema)
  .handler(async ({ data, context }) => {
    requireFreshLogin(context.user.signedInAt, "Einladungen erzeugst du");
    const { token, expiresAt } = await createInvitation(context.user.id, data);
    return { url: `${baseUrl()}/einladung/${token}`, expiresAt };
  });

export const revokeInvitationFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.uuid())
  .handler(async ({ data, context }) => {
    await revokeInvitation(context.user.id, data);
    return { ok: true };
  });

const userIdSchema = z.string().min(1).max(100);

/** Link, mit dem die Steuerberatung oder „vertrieb“ ein neues Passwort setzt (#2300); er kommt nur in dieser Antwort vor */
export const createPasswordLinkFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(userIdSchema)
  .handler(async ({ data, context }) => {
    requireFreshLogin(context.user.signedInAt, "Links für ein neues Passwort erzeugst du");
    const { token, expiresAt } = await createPasswordLink(context.user.id, data);
    return { url: `${baseUrl()}/passwort-neu/${token}`, expiresAt };
  });

export const revokePasswordLinkFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(userIdSchema)
  .handler(async ({ data, context }) => {
    await revokePasswordLink(context.user.id, data);
    return { ok: true };
  });

const accountAction = z.object({ userId: userIdSchema, action: z.enum(["sperren", "entsperren", "entfernen", "passwortErlauben"]) });

/** Einen anderen Zugang sperren, wieder freigeben, entfernen oder die Anmeldung mit Passwort wieder zulassen (#2280) */
export const changeAccountFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(accountAction)
  .handler(async ({ data, context }) => {
    const run = { sperren: lockAccount, entsperren: unlockAccount, entfernen: removeAccount, passwortErlauben: allowPasswordLogin }[data.action];
    await requireFreshForOwner(context.user.signedInAt, data.userId);
    await run(context.user.id, data.userId);
    return { ok: true };
  });

/**
 * Öffentlich für die Seite /einladung/<token>: ob der Link noch gilt, ohne etwas zu verändern. Im SSO-Modus gibt es
 * keine Einladungen; ob der Link je galt, verrät die Antwort dann nicht.
 */
export const checkInvitation = createServerFn({ method: "GET" })
  .validator(z.string().max(200))
  .handler(async ({ data }) => {
    if (ssoOnly()) return { valid: false as const, unavailable: true as const };
    const invitation = await openInvitation(data);
    return invitation
      ? { valid: true as const, role: invitation.role, label: invitation.label, expiresAt: invitation.expiresAt }
      : { valid: false as const, unavailable: false as const };
  });

/**
 * Öffentlich für die Seite /passwort-neu/<token>: ob der Link noch gilt und für welches Konto, ohne etwas zu verändern.
 * Die E-Mail steht dort für den Passwortmanager. Im SSO-Modus gibt es kein Passwort in Haben.
 */
export const checkPasswordLink = createServerFn({ method: "GET" })
  .validator(z.string().max(200))
  .handler(async ({ data }) => {
    if (ssoOnly()) return { valid: false as const, unavailable: true as const };
    const link = await openPasswordLink(data);
    return link ? { valid: true as const, email: link.email, expiresAt: link.expiresAt } : { valid: false as const, unavailable: false as const };
  });

/** Startseite der Steuerberatung: was sich seit dem letzten Besuch geändert hat, und die Jahre für die Exporte; eine Auswahl für alle, deshalb die des Jahresarchivs */
export const getSteuerberatungStart = createServerFn({ method: "GET" })
  .middleware([readMiddleware])
  .handler(async ({ context }) => {
    const [aenderungen, years] = await Promise.all([changesSinceLastVisit(context.user.id), archivJahre()]);
    return { aenderungen, years, role: context.user.role };
  });
