import { APIError, BASE_ERROR_CODES, type BetterAuthOptions } from "better-auth";
import { eq } from "drizzle-orm";
import { accountState, loginMethod, recordLogin } from "./anmeldung.ts";
import { authDatabase, authTransaction } from "./auth-transaction.ts";
import { schema } from "./db/index.ts";
import { isRolle } from "../lib/rollen.ts";
import { confirmSsoSession } from "./sso-callback.ts";

const forbidden = (message: string) => new APIError("FORBIDDEN", { message });
type SessionHooks = NonNullable<NonNullable<BetterAuthOptions["databaseHooks"]>["session"]>;

/** Sitzungen entstehen nach Rollenprüfung; bei Passwort mit 2FA wird erst der zweite Schritt protokolliert. */
export function sessionHooks(sso: boolean): SessionHooks {
  return {
    create: {
      before: async (session, ctx) => {
        if (sso) {
          if (!ctx?.path?.startsWith("/callback/")) throw forbidden("Eine Anmeldung ist nur über SSO möglich.");
          return { data: { ...session, ...(await confirmSsoSession(session.userId)) } };
        }
        const state = await accountState(session.userId, authDatabase());
        // Nur mit Passkey (#2280): erst nach der Prüfung des Passworts und mit derselben Antwort wie bei einem falschen,
        // damit die Antwort nicht verrät, ob es stimmte, auch nicht über die Sperre; auch vor einem späteren zweiten Schritt
        if (state?.passwordLoginDisabled && ctx?.path === "/sign-in/email") throw APIError.from("UNAUTHORIZED", BASE_ERROR_CODES.INVALID_EMAIL_OR_PASSWORD);
        // Ein gesperrter Zugang bekommt keine Sitzung, auch nicht mit Passkey
        if (!state?.role || state.locked) throw forbidden("Dieser Zugang ist gesperrt.");
        // Ein erfolgreich geprüfter Passkey schließt die Anmeldung ab; nur das Passwort benötigt einen zusätzlichen Code.
        // Entscheidung: https://github.com/Speicherstadt/haben/issues/2260#issuecomment-7286945724
        const twoFactorVerified =
          ctx?.path === "/passkey/verify-authentication" || ctx?.path === "/two-factor/verify-totp" || ctx?.path === "/two-factor/verify-backup-code";
        // Art der Anmeldung (#2280): „Nur mit Passkey anmelden“ schaltet nur eine per Passkey eröffnete Sitzung ein
        return {
          data: {
            ...session,
            oidcIssuer: null,
            ssoRole: null,
            ssoCheckedAt: null,
            ssoExpiresAt: null,
            ssoCompanies: null,
            twoFactorVerified,
            loginMethod: loginMethod(ctx?.path),
          },
        };
      },
      // Jede Anmeldung steht im Audit-Log, mit der wirksamen Rolle und Art
      after: async (session, ctx) => {
        if (ctx?.path === "/change-password") return;
        if (ctx?.path?.startsWith("/two-factor/") && ctx.context.session) return;
        if (!sso) {
          const [user] = await authDatabase().select({ enabled: schema.user.twoFactorEnabled }).from(schema.user).where(eq(schema.user.id, session.userId));
          if (user?.enabled && !(session as { twoFactorVerified?: boolean }).twoFactorVerified) return;
        }
        const role = sso ? (session as { ssoRole?: string }).ssoRole : (await accountState(session.userId, authDatabase()))?.role;
        if (isRolle(role)) await recordLogin(session.userId, role, loginMethod(ctx?.path), authTransaction());
      },
    },
  };
}
