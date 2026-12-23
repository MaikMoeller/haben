import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Anfrage, wie Nitro (srvx) sie aus node:http baut: mit der Gegenstelle am Socket */
const vomNetz = (gegenstelle: string, headers: Record<string, string> = {}) =>
  Object.assign(new Request("http://app:3000/api/auth/get-session", { headers }), { runtime: { node: { req: { socket: { remoteAddress: gegenstelle } } } } });

describe("Client-Adresse für Rate-Limits", () => {
  const vorher = process.env.HABEN_TRUSTED_PROXIES;
  let modul: typeof import("./client-ip.ts");

  beforeEach(async () => {
    Object.assign(process.env, {
      DATABASE_URL: "postgres://localhost/haben",
      BETTER_AUTH_SECRET: "x".repeat(32),
      BETTER_AUTH_URL: "https://haben.example.de",
      HABEN_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
    });
    delete process.env.HABEN_TRUSTED_PROXIES;
    vi.resetModules();
    modul = await import("./client-ip.ts");
  });

  afterEach(() => {
    if (vorher === undefined) delete process.env.HABEN_TRUSTED_PROXIES;
    else process.env.HABEN_TRUSTED_PROXIES = vorher;
  });

  it("nimmt hinter Caddy im Container-Netz die Adresse aus X-Forwarded-For", () => {
    expect(modul.clientIp(vomNetz("172.18.0.3", { "x-forwarded-for": "203.0.113.7" }))).toBe("203.0.113.7");
    expect(modul.clientIp(vomNetz("::ffff:10.89.0.2", { "x-forwarded-for": "2001:db8::7" }))).toBe("2001:db8::7");
  });

  it("Angriff: wer die App am Proxy vorbei erreicht, gibt keine Adresse vor", () => {
    expect(modul.clientIp(vomNetz("198.51.100.9", { "x-forwarded-for": "1.1.1.1" }))).toBe("198.51.100.9");
    // Vorher zählte der erste Eintrag: Ein mitgeschickter Anfang der Kette galt auch hinter Caddy
    expect(modul.clientIp(vomNetz("172.18.0.3", { "x-forwarded-for": "1.1.1.1, 203.0.113.7" }))).toBe("203.0.113.7");
  });

  it("Angriff: Client im Heimnetz setzt einen Wert vor die Kette, der Proxy hängt an", () => {
    // Nginx Proxy Manager mit $proxy_add_x_forwarded_for; ohne eigene Angabe zählt nur ein Proxy, auch wenn der Client privat ist
    expect(modul.clientIp(vomNetz("172.18.0.5", { "x-forwarded-for": "9.9.9.9, 192.168.1.20" }))).toBe("192.168.1.20");
  });

  it("vertraut mit HABEN_TRUSTED_PROXIES nur den genannten Proxys, auch mehreren hintereinander", async () => {
    process.env.HABEN_TRUSTED_PROXIES = "192.0.2.10, 2001:db8:1::/48";
    vi.resetModules();
    const eigene = await import("./client-ip.ts");
    expect(eigene.clientIp(vomNetz("172.18.0.3", { "x-forwarded-for": "1.1.1.1" }))).toBe("172.18.0.3");
    expect(eigene.clientIp(vomNetz("192.0.2.10", { "x-forwarded-for": "203.0.113.7" }))).toBe("203.0.113.7");
    expect(eigene.clientIp(vomNetz("2001:db8:1::5", { "x-forwarded-for": "203.0.113.8" }))).toBe("203.0.113.8");
    // CDN vor dem eigenen Proxy: beide genannt, also zwei Sprünge
    expect(eigene.clientIp(vomNetz("192.0.2.10", { "x-forwarded-for": "203.0.113.9, 2001:db8:1::7" }))).toBe("203.0.113.9");
  });

  // Cloudflare hängt die Client-Adresse an ein mitgeschicktes X-Forwarded-For an, cloudflared reicht den Header unverändert weiter
  it("Cloudflare Tunnel direkt vor der App: nimmt die Adresse, die Cloudflare angehängt hat, nicht die mitgeschickte", () => {
    expect(modul.clientIp(vomNetz("172.18.0.4", { "x-forwarded-for": "203.0.113.7" }))).toBe("203.0.113.7");
    expect(modul.clientIp(vomNetz("172.18.0.4", { "x-forwarded-for": "1.1.1.1, 203.0.113.7" }))).toBe("203.0.113.7");
  });

  it("Cloudflare vor Caddy: ein mitgeschicktes CF-Connecting-IP zählt in der App nicht, nur was Caddy in X-Forwarded-For schreibt", () => {
    // Caddyfile aus docs/installation.md, „Cloudflare“: header_up X-Forwarded-For {client_ip}
    expect(modul.clientIp(vomNetz("172.18.0.3", { "x-forwarded-for": "203.0.113.7", "cf-connecting-ip": "1.1.1.1" }))).toBe("203.0.113.7");
    // Ohne diese Zeilen schreibt Caddy die Adresse von Cloudflare: Alle Nutzer dahinter teilen sich einen Zähler
    expect(modul.clientIp(vomNetz("172.18.0.3", { "x-forwarded-for": "173.245.48.9", "cf-connecting-ip": "203.0.113.7" }))).toBe("173.245.48.9");
  });

  it("lehnt ungültige Angaben in HABEN_TRUSTED_PROXIES beim Start ab", async () => {
    process.env.HABEN_TRUSTED_PROXIES = "10.0.0.0/8, caddy";
    vi.resetModules();
    const { env } = await import("./env.ts");
    expect(() => env()).toThrow(/HABEN_TRUSTED_PROXIES/);
  });

  it("eine Anfrage aus dem Prozess selbst zählt wie von einem Proxy auf Loopback", () => {
    expect(modul.clientIp(new Request("http://app:3000/", { headers: { "x-forwarded-for": "127.0.2.5" } }))).toBe("127.0.2.5");
    expect(modul.clientIp(new Request("http://app:3000/"))).toBe("127.0.0.1");
  });

  it("gibt Better Auth die ermittelte Adresse statt eines mitgeschickten Werts", async () => {
    const direkt = modul.mitClientIp(vomNetz("198.51.100.9", { [modul.CLIENT_IP_HEADER]: "1.1.1.1", "x-forwarded-for": "2.2.2.2" }));
    expect(direkt.headers.get(modul.CLIENT_IP_HEADER)).toBe("198.51.100.9");
    // Ohne bestimmbare Adresse fällt der mitgeschickte Wert weg, statt durchzurutschen
    const ohne = modul.mitClientIp(vomNetz("", { [modul.CLIENT_IP_HEADER]: "1.1.1.1" }));
    expect([...ohne.headers]).toEqual([]);
    // Methode und Body bleiben
    const post = modul.mitClientIp(Object.assign(new Request("http://app:3000/api/auth/x", { method: "POST", body: "{}" }), vomNetz("198.51.100.9")));
    expect([post.method, await post.text()]).toEqual(["POST", "{}"]);
  });
});
