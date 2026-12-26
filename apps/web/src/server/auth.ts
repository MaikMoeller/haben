import { passkey } from "@better-auth/passkey";
import { APIError, betterAuth, type BetterAuthOptions, type GenericEndpointContext } from "better-auth";
import { createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { twoFactor } from "better-auth/plugins";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { withBaseline } from "@speicherstadt/auth-baseline";
import { count } from "drizzle-orm";
import { INVITATION_HEADER, claimInvitation, linkInvitation, openInvitation } from "./anmeldung.ts";
import { limitAuthBody } from "./body-limit.ts";
import { CLIENT_IP_HEADER, mitClientIp } from "./client-ip.ts";
import { atomicAuthCallback, authDatabase, authDatabaseProxy, passwordChangeTransaction } from "./auth-transaction.ts";
import { changePasswordRequest } from "./change-password.ts";
import { PASSWORD_LOGIN_PATH, passkeyMinimumResponse, passwordLoginRequest } from "./passwort-anmeldung.ts";
import { passwordLinkRequest } from "./passwort-link.ts";
import { schema } from "./db/index.ts";
import { env } from "./env.ts";
import { freshLogin } from "./frische-anmeldung.ts";
import { oidcProvider } from "./oidc.ts";
import { checkSetupCode } from "./setup-code.ts";
import { requireGrantedProof, revokeRejectedIdentity } from "./sso-callback.ts";
import { modeStartupProblem } from "./sso-mode.ts";
import { enforceMode, LOCAL_AUTH_PATHS, ssoOnly } from "./sso-policy.ts";
import { SESSION_NOT_FRESH } from "../lib/auth-fehler.ts";
import { passkeyNameError } from "../lib/passkey-name.ts";
import { PASSWORT_LINK_PFAD, PASSWORT_MAX, PASSWORT_MIN } from "../lib/passwort.ts";
import { sessionHooks } from "./auth-session.ts";
import { prepareTwoFactor, twoFactorAuthRequest } from "./two-factor-request.ts";

const forbidden = (message: string) => new APIError("FORBIDDEN", { message });

/** Standardmodus: das erste Konto ist der Inhaber, jedes weitere kommt nur mit einer Einladung und mit deren Rolle */
async function localUserRole(user: { email: string }, invitation: string | null | undefined) {
  if (invitation) {
    const claimed = await claimInvitation(invitation, user.email);
    if (!claimed) throw forbidden("Die Einladung ist ungültig, abgelaufen oder schon eingelöst.");
    return claimed.role;
  }
  const [row] = await authDatabase().select({ n: count() }).from(schema.user);
  if ((row?.n ?? 0) > 0) throw forbidden("Haben ist bereits eingerichtet. Weitere Zugänge gibt es nur per Einladung.");
  return "inhaber" as const;
}

function createAuth() {
  const baseUrl = new URL(env().BETTER_AUTH_URL);
  const sso = ssoOnly();
  // Mindestwerte aus bausteine: Rate-Limit 20 je Minute, Codes des zweiten Faktors 5 je Minute, Adresse nur aus
  // CLIENT_IP_HEADER (handleAuth, client-ip.ts), /update-user und /change-email gesperrt, keine Tokens des Anbieters
  const optionen = withBaseline(
    {
      baseURL: baseUrl.origin,
      secret: env().BETTER_AUTH_SECRET,
      database: drizzleAdapter(authDatabaseProxy, { provider: "pg", schema }),
      // Standardmodus: Passwort für die Ersteinrichtung und als Rückfallebene, Anmeldung per Passkey. SSO-Modus: nichts Lokales.
      emailAndPassword: { enabled: !sso, minPasswordLength: PASSWORT_MIN, maxPasswordLength: PASSWORT_MAX },
      disabledPaths: sso ? LOCAL_AUTH_PATHS : [],
      account: {
        // Keine Verknüpfung und keine Zusammenführung anhand gleicher E-Mail; bestehende Konten übernimmt nur der Betreiber
        accountLinking: { enabled: false },
        storeStateStrategy: "database",
      },
      session: {
        additionalFields: {
          oidcIssuer: { type: "string", input: false, required: false },
          ssoRole: { type: "string", input: false, required: false },
          ssoCheckedAt: { type: "date", input: false, required: false },
          ssoExpiresAt: { type: "date", input: false, required: false },
          ssoCompanies: { type: "string[]", input: false, required: false },
          loginMethod: { type: "string", input: false, required: false },
          twoFactorVerified: { type: "boolean", input: false, required: false, defaultValue: false },
        },
      },
      // Nur die erste Zeile der festen Meldung: Argumente und Folgezeilen können SQL-Parameter und Sitzungstokens enthalten
      logger: { level: "error", log: (_level, message) => console.error(`Better Auth: ${message.split("\n")[0]!.slice(0, 200)}`) },
      // Better-Call würde ungefangene Adapterfehler trotz deaktiviertem Logger samt SQL-Parametern ausgeben.
      onAPIError: { throw: true },
      plugins: [
        ...oidcProvider(),
        ...(sso ? [] : [passkey({ rpID: baseUrl.hostname, rpName: "Haben", origin: baseUrl.origin }), twoFactor({ issuer: "Haben" })]),
        tanstackStartCookies(),
      ],
      user: {
        // Rolle und Sperre setzt nur der Server (Hooks unten, Modul zugang), nie die Anfrage
        additionalFields: {
          role: { type: "string", input: false, required: false },
          lockedAt: { type: "date", input: false, required: false },
          // Für die Oberfläche in der Sitzung; schalten nur über PASSWORD_LOGIN_PATH (passwort-anmeldung.ts) oder Zugänge
          passwordLoginDisabledAt: { type: "date", input: false, required: false },
        },
      },
      ...authHooks(sso),
    },
    { clientIpHeader: CLIENT_IP_HEADER },
  );
  return betterAuth(optionen);
}

/** Passwortwechsel nur mit Abmelden der anderen Sitzungen und nur mit einem anderen neuen Passwort */
function checkPasswordChange(ctx: GenericEndpointContext) {
  if (!passwordChangeTransaction() || ctx.body?.revokeOtherSessions !== true) {
    throw forbidden("Beim Passwortwechsel müssen die anderen Sitzungen abgemeldet werden.");
  }
  const { currentPassword, newPassword } = ctx.body;
  // Better Auth normalisiert beide Passwörter vor dem Hashen: https://github.com/better-auth/utils/blob/v0.5.1/src/password.node.ts
  if (typeof currentPassword === "string" && typeof newPassword === "string" && currentPassword.normalize("NFKC") === newPassword.normalize("NFKC")) {
    throw new APIError("BAD_REQUEST", { code: "PASSWORD_UNCHANGED", message: "Wähle ein anderes neues Passwort." });
  }
}

/** Ein Konto legt nur an, wer den Einrichtungscode aus dem Server-Log (erstes Konto) oder eine gültige Einladung hat */
async function checkSignUp(ctx: GenericEndpointContext) {
  const invitation = ctx.headers?.get(INVITATION_HEADER);
  if (invitation) {
    if (!(await openInvitation(invitation))) throw forbidden("Die Einladung ist ungültig, abgelaufen oder schon eingelöst.");
  } else if (!checkSetupCode(ctx.headers?.get("x-haben-setup-code"))) {
    throw forbidden("Der Einrichtungscode stimmt nicht.");
  }
}

/**
 * Name eines Passkeys (#2301) beim Umbenennen und beim Speichern eines neuen: Better Auth speichert den Namen aus dem Body
 * von verify-registration und verlangt selbst nur beim Umbenennen einen nicht leeren, eine Höchstlänge kennt es nicht.
 */
const PASSKEY_NAME_PATHS = new Set(["/passkey/update-passkey", "/passkey/verify-registration"]);

function checkPasskeyName(ctx: GenericEndpointContext) {
  if (!PASSKEY_NAME_PATHS.has(ctx.path)) return;
  const message = passkeyNameError(ctx.body?.name);
  if (message) throw new APIError("BAD_REQUEST", { code: "PASSKEY_NAME", message });
}

/**
 * Ein neuer Passkey ist ein dauerhafter Zugang, deshalb nur kurz nach der Anmeldung; Better Auth selbst reicht eine Sitzung
 * unter 24 Stunden. `createSession` gäbe dabei eine neue Sitzung ohne Anmeldung, Haben braucht es nicht
 * (@better-auth/passkey 1.7.20). Ohne Sitzung lehnt Better Auth ab.
 */
const PASSKEY_ADD_PATHS = new Set(["/passkey/generate-register-options", "/passkey/verify-registration"]);

async function checkPasskeyAdd(ctx: GenericEndpointContext) {
  if (!PASSKEY_ADD_PATHS.has(ctx.path)) return;
  if (ctx.body?.createSession) throw forbidden("Ein neuer Passkey eröffnet keine Sitzung.");
  const current = await getSessionFromCtx(ctx, { disableCookieCache: true, disableRefresh: true });
  if (current && !freshLogin(new Date(current.session.createdAt))) throw new APIError("FORBIDDEN", { code: "SESSION_NOT_FRESH", message: SESSION_NOT_FRESH });
}

/**
 * Im Schlüsselbund des Systems (iCloud, Google Passwortmanager) steht beim Passkey die E-Mail des Zugangs, in Haben der
 * gewählte Name (Entscheidung von Thomas, #2301). generate-register-options nähme sonst die Query `name`, die der Client
 * von Better Auth mit dem Namen für Haben füllt, als WebAuthn-`userName` (@better-auth/passkey 1.7.20). Ohne Sitzung
 * bleibt die Query, wie sie ist, und Better Auth lehnt ab.
 */
async function passkeyUserName(ctx: GenericEndpointContext) {
  if (ctx.path !== "/passkey/generate-register-options") return;
  const current = await getSessionFromCtx(ctx, { disableCookieCache: true, disableRefresh: true });
  if (!current) return;
  // hooks.before darf einen geänderten Kontext zurückgeben; Better Auth übernimmt ihn vor dem Endpunkt (api/dispatch)
  return { context: { query: { ...ctx.query, name: current.user.email } } };
}

function authHooks(sso: boolean): Pick<BetterAuthOptions, "hooks" | "databaseHooks"> {
  return {
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        await enforceMode(ctx);
        await prepareTwoFactor(ctx);
        if (ctx.path === "/change-password") checkPasswordChange(ctx);
        checkPasskeyName(ctx);
        await checkPasskeyAdd(ctx);
        if (ctx.path === "/sign-up/email") await checkSignUp(ctx);
        return passkeyUserName(ctx);
      }),
    },
    databaseHooks: {
      account: {
        create: {
          before: async (account) => {
            if (sso !== (account.providerId === "oidc")) throw forbidden("Diese Zuordnung passt nicht zur Betriebsart.");
          },
        },
      },
      user: {
        create: {
          // SSO: nur mit geprüfter Gruppenzuordnung im Callback, ohne lokale Rolle. Standard: Einrichtung oder Einladung.
          before: async (user, ctx) => {
            if (sso) {
              requireGrantedProof();
              return { data: { ...user, role: null } };
            }
            if (ctx?.path !== "/sign-up/email") throw forbidden("Konten entstehen hier nur über Einrichtung oder Einladung.");
            return { data: { ...user, role: await localUserRole(user, ctx.headers?.get(INVITATION_HEADER)) } };
          },
          after: async (user, ctx) => {
            const invitation = !sso && ctx?.headers?.get(INVITATION_HEADER);
            if (invitation) await linkInvitation(invitation, user.id);
          },
        },
      },
      session: sessionHooks(sso),
    },
  };
}

let instance: ReturnType<typeof createAuth> | undefined;

export function auth() {
  instance ??= createAuth();
  return instance;
}

/**
 * Better Auth holt die Discovery beim ersten Aufbau ohne Zeitlimit. Hängt der Anbieter, soll das weder Discovery-Wartezeit
 * ohne Ende noch eine belegte Datenbankverbindung kosten: nach zehn Sekunden gilt SSO als gerade nicht verfügbar.
 */
export async function authContextReady(): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      auth().$context,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("OIDC_TIMEOUT")), 10_000);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

const loginUrl = (reason: string) => `${env().BETTER_AUTH_URL.replace(/\/$/, "")}/login?sso=${reason}`;

/** Einstieg für /api/auth/*: Startprüfung der Betriebsart, Callback atomar, Anbieterstörungen ohne Datenbankverbindung */
async function handleAuthRequest(request: Request): Promise<Response> {
  const problem = await modeStartupProblem();
  if (problem) return new Response(problem, { status: 503 });
  if (ssoOnly() && !(await authContextReady())) return new Response("Die SSO-Anmeldung ist vorübergehend nicht verfügbar.", { status: 503 });
  const current = auth();
  const path = new URL(request.url).pathname;
  if (ssoOnly() && path === "/api/auth/callback/oidc") {
    return atomicAuthCallback(() => current.handler(request), { errorUrl: loginUrl, afterRejection: revokeRejectedIdentity });
  }
  const post = request.method === "POST" ? path.replace(/\/+$/, "") : null;
  // Lehnt im SSO-Modus selbst ab, statt an Better Auth durchzufallen: ein Link aus dem Standardmodus gilt dort nicht
  if (post === PASSWORT_LINK_PFAD) return passwordLinkRequest(request);
  const localPost = ssoOnly() ? null : post;
  if (localPost === "/api/auth/change-password") return changePasswordRequest(current, request);
  if (localPost === PASSWORD_LOGIN_PATH) return passwordLoginRequest(current, request);
  if (localPost === "/api/auth/passkey/delete-passkey") return passkeyMinimumResponse(() => current.handler(request));
  if (localPost?.startsWith("/api/auth/two-factor/")) return twoFactorAuthRequest(current, request);
  return current.handler(request);
}

/** Keine SQL-Parameter, Codes oder Providerdetails aus unerwarteten Fehlern nach außen oder ins Log geben. */
export async function handleAuth(original: Request): Promise<Response> {
  try {
    const request = await limitAuthBody(mitClientIp(original));
    if (!request) return new Response("Anfrage zu groß", { status: 413 });
    return await handleAuthRequest(request);
  } catch (error) {
    console.error(`Anmeldung: unerwarteter Fehler (${error instanceof Error ? error.name : "unbekannt"})`);
    return new Response("Die Anmeldung ist vorübergehend nicht verfügbar.", { status: 503 });
  }
}
