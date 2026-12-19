import { describe, expect, it } from "vitest";
import { createMocoClient, MocoApiError, type MocoClientOptions, mocoDomain, nextLink } from "./client.ts";

interface Call {
  url: string;
  headers: Record<string, string>;
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function setup(handler: (call: Call) => Response | Promise<Response>, opts: Partial<MocoClientOptions> = {}) {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  let clock = 1_000_000;
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), headers: Object.fromEntries(new Headers(init?.headers).entries()) };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  const client = createMocoClient({
    domain: "firma",
    apiKey: "schluessel",
    fetch: fetchFn,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    ...opts,
  });
  return { client, calls, sleeps };
}

async function collect<T>(gen: AsyncGenerator<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of gen) out.push(x);
  return out;
}

describe("mocoDomain", () => {
  it("nimmt Subdomain, Host oder Adresse und lehnt Unsinn ab", () => {
    expect(mocoDomain("firma")).toBe("firma");
    expect(mocoDomain(" Firma.mocoapp.com ")).toBe("firma");
    expect(mocoDomain("https://firma.mocoapp.com/invoices")).toBe("firma");
    expect(mocoDomain("böse domain")).toBeNull();
    expect(mocoDomain("")).toBeNull();
  });
});

describe("nextLink", () => {
  it("liest rel=next aus dem Header Link", () => {
    expect(nextLink('<https://firma.mocoapp.com/api/v1/invoices?page=1>; rel="prev", <https://firma.mocoapp.com/api/v1/invoices?page=3>; rel="next"')).toBe(
      "https://firma.mocoapp.com/api/v1/invoices?page=3",
    );
    expect(nextLink('<https://firma.mocoapp.com/api/v1/invoices?page=1>; rel="prev"')).toBeNull();
    expect(nextLink(null)).toBeNull();
  });
});

describe("createMocoClient", () => {
  it("meldet sich mit Token an und folgt den Seiten über Link, mit einer Sekunde Abstand", async () => {
    const { client, calls, sleeps } = setup((call) =>
      call.url.endsWith("/invoices")
        ? json([{ id: 1, identifier: "RE-1" }], 200, { link: '<https://firma.mocoapp.com/api/v1/invoices?page=2>; rel="next"' })
        : json([{ id: 2, identifier: "RE-2" }]),
    );
    expect((await collect(client.invoices())).map((i) => i.identifier)).toEqual(["RE-1", "RE-2"]);
    expect(calls.map((c) => c.url)).toEqual(["https://firma.mocoapp.com/api/v1/invoices", "https://firma.mocoapp.com/api/v1/invoices?page=2"]);
    expect(calls[0]!.headers.authorization).toBe("Token token=schluessel");
    expect(sleeps).toEqual([1000]);
  });

  it("wartet bei 429 und versucht es erneut", async () => {
    let first = true;
    const { client, sleeps } = setup(() => {
      if (first) {
        first = false;
        return new Response("", { status: 429 });
      }
      return json([]);
    });
    expect(await collect(client.offers())).toEqual([]);
    expect(sleeps.some((ms) => ms >= 8000)).toBe(true);
  });

  it("meldet einen abgelehnten Schlüssel verständlich", async () => {
    const { client } = setup(() => json({ message: "unauthorized" }, 401));
    const error = await client.session().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MocoApiError);
    expect((error as MocoApiError).status).toBe(401);
    expect((error as Error).message).toContain("lehnt den API-Schlüssel ab");
  });

  it("lädt das PDF einer Rechnung samt Dateiname", async () => {
    const { client, calls } = setup(
      () =>
        new Response(new Uint8Array([37, 80, 68, 70]), {
          headers: { "content-type": "application/pdf", "content-disposition": 'attachment; filename="RE-1.pdf"' },
        }),
    );
    const file = await client.invoicePdf("1");
    expect(calls[0]!.url).toBe("https://firma.mocoapp.com/api/v1/invoices/1.pdf");
    expect(file).toMatchObject({ mimeType: "application/pdf", filename: "RE-1.pdf" });
    expect(file.bytes.byteLength).toBe(4);
  });

  it("folgt einem Link zur nächsten Seite nur auf derselben Adresse und schickt den Schlüssel nie anderswohin", async () => {
    const { client, calls } = setup(() => json([{ id: 1 }], 200, { link: '<https://fremd.example/api/v1/invoices?page=2>; rel="next"' }));
    await expect(collect(client.invoices())).rejects.toThrow("andere Adresse");
    expect(calls.map((c) => c.url)).toEqual(["https://firma.mocoapp.com/api/v1/invoices"]);
  });

  it("fragt Projekte und Firmen nach Kennungen in Blöcken zu 100 ab und ohne Kennung gar nicht", async () => {
    const { client, calls } = setup(() => json([]));
    const ids = Array.from({ length: 150 }, (_, i) => String(i + 1));
    await collect(client.projects(ids));
    await collect(client.companies(ids));
    await collect(client.projects([]));
    await collect(client.companies([]));
    const idsOf = (url: string) => new URL(url).searchParams.get("ids")?.split(",").length;
    expect(calls.map((c) => [new URL(c.url).pathname, idsOf(c.url)])).toEqual([
      ["/api/v1/projects", 100],
      ["/api/v1/projects", 50],
      ["/api/v1/companies", 100],
      ["/api/v1/companies", 50],
    ]);
  });

  it("lehnt eine Antwort ab, die keine Liste ist", async () => {
    const { client } = setup(() => json({ id: 1 }));
    await expect(collect(client.companies())).rejects.toThrow("keine Liste");
  });
});
