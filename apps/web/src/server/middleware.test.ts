import { beforeEach, describe, expect, it, vi } from "vitest";
import { NICHT_ANGEMELDET } from "../lib/anmeldestatus.ts";
import { SSO_VORAB_HEADER, SSO_VORAB_VALUE } from "../lib/sso-vorab.ts";
import type { SessionUser } from "./rollen.ts";

const response = vi.hoisted(() => ({ headers: new Headers(), status: 200 }));
vi.mock("@tanstack/react-start/server", () => ({
  getRequestHeaders: () => new Headers({ cookie: "better-auth.session_token=abgelaufen" }),
  setResponseHeader: (name: string, value: string) => response.headers.set(name, value),
  setResponseStatus: (status: number) => {
    response.status = status;
  },
}));

const config = vi.hoisted(() => ({ HABEN_READONLY: false, HABEN_READONLY_HINWEIS: "Umzug" }));
vi.mock("./env.ts", () => ({ env: () => config }));
vi.mock("./rollen.ts", () => ({
  sessionUser: vi.fn(),
  darf: (role: string, zugriff: string) => role === "inhaber" || (role === "steuerberatung" && zugriff === "lesen"),
}));
vi.mock("./sso-policy.ts", () => ({ ssoSitzungAbgelaufen: vi.fn() }));
vi.mock("./db/actor.ts", () => ({
  ReadOnlyError: class ReadOnlyError extends Error {},
  runReadOnly: vi.fn((work: () => unknown) => work()),
}));
vi.mock("./errors.ts", () => ({
  clientError: (message: string) => new Error(message),
  reportInternalError: () => "Interner Fehler",
  userClientError: vi.fn(),
}));
vi.mock("./log-kontext.ts", () => ({
  withLogComponent: (_component: string, work: () => unknown) => work(),
}));

const { authMiddleware, readMiddleware } = await import("./middleware.ts");
const { ReadOnlyError, runReadOnly } = await import("./db/actor.ts");
const { sessionUser } = await import("./rollen.ts");
const { ssoSitzungAbgelaufen } = await import("./sso-policy.ts");

const konto = (id: string, role: SessionUser["role"]): SessionUser => ({
  id,
  name: id,
  email: `${id}@example.de`,
  role,
  signedInAt: new Date("2026-01-01T00:00:00Z"),
  nurPasskey: false,
  mitPasskey: false,
  ssoExpiresAt: Date.now() + 60_000,
  ssoCompanies: [],
});
const inhaber = konto("inhaber", "inhaber");
const steuerberatung = konto("stb", "steuerberatung");

async function call(middleware: typeof authMiddleware, next: () => Promise<unknown>, method = "GET") {
  const server = (middleware as unknown as { options: { server: (options: { method: string; next: () => Promise<unknown> }) => Promise<unknown> } }).options
    .server;
  return server({ next, method });
}

describe("SSO-Vorabmarker der Server-Middleware", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    response.headers = new Headers();
    response.status = 200;
    vi.mocked(ssoSitzungAbgelaufen).mockReturnValue(false);
  });

  it("sperrt bei einer nur lesbaren Instanz auch den Inhaber vor dem POST-Handler und schützt GET (#947)", async () => {
    vi.mocked(sessionUser).mockResolvedValue(inhaber);
    const next = vi.fn().mockResolvedValue("Ergebnis");
    config.HABEN_READONLY = true;
    try {
      await expect(call(authMiddleware, next, "POST")).rejects.toThrow("Diese Instanz ist nur lesbar. Umzug");
      expect(response.status).toBe(403);
      expect(next).not.toHaveBeenCalled();
      await expect(call(authMiddleware, next)).resolves.toBe("Ergebnis");
      expect(runReadOnly).toHaveBeenCalledOnce();
    } finally {
      config.HABEN_READONLY = false;
    }
  });

  it("markiert nur die abgelaufene SSO-Sitzung und führt next nicht aus", async () => {
    vi.mocked(sessionUser).mockResolvedValue(null);
    vi.mocked(ssoSitzungAbgelaufen).mockReturnValue(true);
    const next = vi.fn();

    await expect(call(authMiddleware, next)).rejects.toThrow(NICHT_ANGEMELDET);

    expect(next).not.toHaveBeenCalled();
    expect(response.status).toBe(401);
    expect(response.headers.get(SSO_VORAB_HEADER)).toBe(SSO_VORAB_VALUE);
    expect(ssoSitzungAbgelaufen).toHaveBeenCalledWith(expect.any(Headers), false);
  });

  it("lässt eine gewöhnliche 401 ohne Marker", async () => {
    vi.mocked(sessionUser).mockResolvedValue(null);
    const next = vi.fn();

    await expect(call(authMiddleware, next)).rejects.toThrow(NICHT_ANGEMELDET);

    expect(next).not.toHaveBeenCalled();
    expect(response.status).toBe(401);
    expect(response.headers.has(SSO_VORAB_HEADER)).toBe(false);
  });

  it("lässt einen gültigen Nutzer ohne Marker durch", async () => {
    vi.mocked(sessionUser).mockResolvedValue(inhaber);
    const next = vi.fn().mockResolvedValue("Ergebnis");

    await expect(call(authMiddleware, next)).resolves.toBe("Ergebnis");

    expect(next).toHaveBeenCalledOnce();
    expect(response.headers.has(SSO_VORAB_HEADER)).toBe(false);
    expect(ssoSitzungAbgelaufen).not.toHaveBeenCalled();
  });

  it("markiert weder fehlende Rolle noch einen Nur-Lesen-Fehler", async () => {
    vi.mocked(sessionUser).mockResolvedValue(steuerberatung);

    await expect(call(authMiddleware, vi.fn())).rejects.toThrow("Das darf nur der Inhaber");
    expect(response.status).toBe(403);
    expect(response.headers.has(SSO_VORAB_HEADER)).toBe(false);

    response.status = 200;
    await expect(call(readMiddleware, vi.fn().mockRejectedValue(new ReadOnlyError()))).rejects.toThrow("Das darf nur der Inhaber");
    expect(response.status).toBe(403);
    expect(response.headers.has(SSO_VORAB_HEADER)).toBe(false);
  });

  it("markiert keinen Fehler aus dem Fach-Handler", async () => {
    vi.mocked(sessionUser).mockResolvedValue(inhaber);
    const next = vi.fn().mockRejectedValue(new Error("internes Detail"));

    await expect(call(authMiddleware, next)).rejects.toThrow("Interner Fehler");

    expect(next).toHaveBeenCalledOnce();
    expect(response.headers.has(SSO_VORAB_HEADER)).toBe(false);
    expect(ssoSitzungAbgelaufen).not.toHaveBeenCalled();
  });
});
