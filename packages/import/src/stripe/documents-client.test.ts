import { describe, expect, it } from "vitest";
import { stripeDocumentsClient } from "./documents-client.ts";
import { StripeApiError } from "./http.ts";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const list = (data: unknown[], hasMore = false) => json({ object: "list", data, has_more: hasMore });

const line = (id: string) => ({ id, amount: 100, period: { start: 1_790_000_000, end: 1_792_000_000 } });
const invoice = (id: string, lines: unknown = { data: [line("il_1")], has_more: false }) => ({
  id,
  currency: "eur",
  total: 595,
  status_transitions: {},
  lines,
});

/** Client mit nachgebautem Stripe und einer Uhr, die nur beim Warten weiterläuft; hält Adresse, Optionen und Zeit jedes Abrufs fest */
function fakeStripe(answer: (url: URL, call: number) => Response) {
  const clock = { now: 1_000_000 };
  const calls: { url: URL; headers: Headers; redirect?: string; at: number }[] = [];
  const fetchMock = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, headers: new Headers(init?.headers), redirect: init?.redirect, at: clock.now });
    return answer(url, calls.length);
  }) as typeof fetch;
  const sleep = async (ms: number) => {
    clock.now += ms;
  };
  return { calls, clock, client: stripeDocumentsClient({ apiKey: "rk_live_beispiel", fetch: fetchMock, now: () => clock.now, sleep }) };
}

/** Inhalt ohne Ende in Stücken zu 1 MB; hält fest, wie viel davon abgeholt wurde und ob das Lesen abbrach */
function endlessBody() {
  const megabyte = new Uint8Array(1024 * 1024);
  const state = { sent: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      state.sent++;
      controller.enqueue(megabyte);
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { state, body };
}

describe("stripeDocumentsClient", () => {
  it("holt alle Seiten des Zeitraums mit fester API-Version; was auf zwei Seiten steht, zählt einmal", async () => {
    const { client, calls } = fakeStripe((url) =>
      url.searchParams.has("starting_after") ? list([invoice("in_b"), invoice("in_c")]) : list([invoice("in_a"), invoice("in_b")], true),
    );
    expect((await client.invoices({ gte: 100, lt: 200 })).map((i) => i.id)).toEqual(["in_a", "in_b", "in_c"]);
    expect(calls[0]!.url.pathname).toBe("/v1/invoices");
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ "created[gte]": "100", "created[lt]": "200", limit: "100" });
    expect(calls[0]!.headers.get("stripe-version")).toBe("2025-03-31.basil");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer rk_live_beispiel");
    expect(calls[1]!.url.searchParams.get("starting_after")).toBe("in_b");
  });

  it("holt die übrigen Positionen nach, wenn die Liste der Rechnungen nur die ersten nennt", async () => {
    const { client, calls } = fakeStripe((url) =>
      url.pathname === "/v1/invoices"
        ? list([invoice("in_a"), invoice("in_viele", { data: [line("il_1")], has_more: true })])
        : list([line("il_1"), line("il_2")]),
    );
    const [first, second] = await client.invoices({ gte: 100, lt: 200 });
    expect(first!.lines.data.map((l) => l.id)).toEqual(["il_1"]);
    expect(second!.lines).toMatchObject({ data: [{ id: "il_1" }, { id: "il_2" }], has_more: false });
    expect(calls.map((c) => c.url.pathname)).toEqual(["/v1/invoices", "/v1/invoices/in_viele/lines"]);
  });

  it("startet nach einem Fehler bei den Positionen keinen weiteren Abruf", async () => {
    const more = { data: [line("il_1")], has_more: true };
    const { client, calls } = fakeStripe((url) =>
      url.pathname === "/v1/invoices" ? list(["in_a", "in_b", "in_c"].map((id) => invoice(id, more))) : json({ error: { message: "Fehlendes Recht" } }, 403),
    );
    await expect(client.invoices({ gte: 100, lt: 200 })).rejects.toThrow("Zugriff abgelehnt: Fehlendes Recht");
    expect(calls.map((c) => c.url.pathname)).toEqual(["/v1/invoices", "/v1/invoices/in_a/lines"]);
  });

  it("holt die Gutschriften des Zeitraums", async () => {
    const { client, calls } = fakeStripe(() => list([]));
    expect(await client.creditNotes({ gte: 100, lt: 200 })).toEqual([]);
    expect(calls.map(({ url }) => `${url.pathname}${url.search}`)).toEqual(["/v1/credit_notes?created%5Bgte%5D=100&created%5Blt%5D=200&limit=100"]);
  });

  it("versucht es nach einem Netzwerkfehler noch dreimal, nach 1, 2 und 4 Sekunden", async () => {
    const { client, calls } = fakeStripe(() => {
      throw new TypeError("fetch failed");
    });
    await expect(client.creditNotes({ gte: 1, lt: 2 })).rejects.toMatchObject({ status: 0 });
    expect(calls.map(({ at }) => at - calls[0]!.at)).toEqual([0, 1000, 3000, 7000]);
  });

  it("liefert die Steuersätze nach ihrer ID, auch deaktivierte", async () => {
    const { client, calls } = fakeStripe(() => list([{ id: "txr_19", percentage: 19, active: false }]));
    expect((await client.taxRates()).get("txr_19")).toMatchObject({ percentage: 19 });
    expect(calls[0]!.url.searchParams.has("active")).toBe(false);
  });

  it("beginnt höchstens 20 Abrufe je Sekunde, auch wenn viele zugleich warten, und wiederholt nach 429 zur genannten Zeit", async () => {
    const { client, calls, clock } = fakeStripe((_, call) =>
      call === 1 ? json({ error: { message: "Too many requests" } }, 429, { "retry-after": "2" }) : list([]),
    );
    await Promise.all([client.taxRates(), client.taxRates(), client.taxRates()]);
    expect(calls).toHaveLength(4);
    expect(calls.slice(1).every((call, i) => call.at - calls[i]!.at >= 50)).toBe(true);
    expect(calls.at(-1)!.at - calls[0]!.at).toBeGreaterThanOrEqual(2000);
    // Stellt der Server seine Uhr eine Stunde zurück, wartet Haben nicht so lange
    clock.now -= 3_600_000;
    const before = clock.now;
    await client.taxRates();
    expect(calls.at(-1)!.at - before).toBeLessThanOrEqual(50);
  });

  it("nennt bei fehlenden Rechten den Schlüssel nicht, auch nicht aus maskierten Zeichen im JSON", async () => {
    const { client } = fakeStripe((_, call) => {
      const body = JSON.stringify({ error: { message: "The provided key 'rk_live_beispiel' does not have the required permissions" } });
      return new Response(call === 1 ? body : body.replaceAll("_", "\\u005f"), { status: 403 });
    });
    for (const _ of [1, 2]) {
      const error = await client.creditNotes({ gte: 1, lt: 2 }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(StripeApiError);
      expect(error).toMatchObject({ status: 403, message: "Zugriff abgelehnt: The provided key '…' does not have the required permissions" });
    }
  });

  it("lädt PDFs nur von Stripe und ohne den API-Schlüssel", async () => {
    const pdf = new TextEncoder().encode("%PDF-1.7 erfunden");
    const { client, calls } = fakeStripe(() => new Response(pdf));
    expect(await client.pdf("https://pay.stripe.com/invoice/acct_x/live_y/pdf?s=ap")).toEqual(pdf);
    expect(calls[0]!.headers.get("authorization")).toBeNull();
    for (const url of [
      "https://beispiel.example/pdf",
      "http://pay.stripe.com/pdf",
      "https://stripe.com.beispiel.example/pdf",
      "https://beispielstripe.com/pdf",
      "keine Adresse",
    ]) {
      await expect(client.pdf(url)).rejects.toThrow("gehört nicht zu Stripe");
    }
    expect(calls).toHaveLength(1);
  });

  it("nennt in einer Fehlermeldung die geheime Adresse des PDFs nicht", async () => {
    const url = "https://pay.stripe.com/invoice/acct_x/live_geheim/pdf";
    const broken = new ReadableStream({
      start(controller) {
        controller.error(new TypeError(`connection reset: ${url}`));
      },
    });
    const { client } = fakeStripe((_, call) => {
      if (call === 1) return new Response(`URL expired: ${url}`, { status: 400 });
      if (call === 2) return new Response(broken);
      throw new TypeError(`fetch failed: ${url}`);
    });
    const refused = { status: 400, message: "Stripe liefert die Datei nicht (HTTP 400).", path: "Datei" };
    const offline = { status: 0, message: "Stripe liefert die Datei nicht (Netzwerkfehler).", path: "Datei" };
    for (const expected of [refused, offline, offline]) {
      const error = await client.pdf(url).catch((e: unknown) => e);
      expect(error).toMatchObject(expected);
      expect((error as Error).cause).toBeUndefined();
    }
  });

  it("folgt beim PDF Weiterleitungen nur zu Stripe und seinem Dateispeicher", async () => {
    const pdf = new TextEncoder().encode("%PDF-1.7 erfunden");
    const { client, calls } = fakeStripe((url) =>
      url.hostname === "pay.stripe.com" ? new Response(null, { status: 302, headers: { location: url.searchParams.get("to") ?? "" } }) : new Response(pdf),
    );
    const redirected = (to: string) => client.pdf(`https://pay.stripe.com/pdf?to=${encodeURIComponent(to)}`);
    // Rechnungen liegen bei S3, Gutschriften unter files.stripe.com
    for (const to of ["https://stripe-upload-api.s3.us-west-1.amazonaws.com/x?X-Amz-Signature=y", "https://files.stripe.com/links/x"]) {
      expect(await redirected(to)).toEqual(pdf);
      expect(calls.at(-1)!.url.href).toBe(to);
    }
    // fetch darf nicht selbst folgen, und der Schlüssel geht an keine der Adressen
    expect(calls.map((call) => [call.redirect, call.headers.get("authorization")])).toEqual(Array.from({ length: 4 }, () => ["manual", null]));
    const foreign = [
      "http://127.0.0.1/admin",
      "http://files.stripe.com/x",
      "https://169.254.169.254/latest/meta-data",
      "https://beispiel.s3.us-west-1.amazonaws.com/x",
      "https://stripe-upload-api.s3.us-west-1.amazonaws.com.beispiel.example/x",
    ];
    for (const to of foreign) await expect(redirected(to)).rejects.toThrow("gehört nicht zu Stripe");
    // Ohne Ziel im Kreis
    await expect(redirected("")).rejects.toThrow("zu viele Weiterleitungen");
    expect(calls.slice(4).every((call) => call.url.hostname === "pay.stripe.com")).toBe(true);
  });

  it("nimmt nur ein PDF an, höchstens 20 MB groß; ein größeres bricht es ab, angekündigt oder beim Lesen", async () => {
    const announced = endlessBody();
    const unannounced = endlessBody();
    const { client } = fakeStripe((_, call) => {
      if (call === 1) return new Response("<html>Login</html>");
      return call === 2 ? new Response(announced.body, { headers: { "content-length": String(21 * 1024 * 1024) } }) : new Response(unannounced.body);
    });
    await expect(client.pdf("https://pay.stripe.com/a/pdf")).rejects.toThrow("statt des PDFs etwas anderes");
    await expect(client.pdf("https://pay.stripe.com/b/pdf")).rejects.toThrow("größer als 20 MB");
    await expect(client.pdf("https://pay.stripe.com/c/pdf")).rejects.toThrow("größer als 20 MB");
    expect([announced.state.cancelled, unannounced.state.cancelled]).toEqual([true, true]);
    expect(announced.state.sent).toBeLessThan(3);
    expect(unannounced.state.sent).toBeLessThan(25);
  });

  it("liest von einer Fehlerantwort nur den Anfang", async () => {
    const answers = [endlessBody(), endlessBody()];
    const { client } = fakeStripe((_, call) => new Response(answers[call - 1]!.body, { status: 400 }));
    await expect(client.pdf("https://pay.stripe.com/a/pdf")).rejects.toThrow("HTTP 400");
    await expect(client.creditNotes({ gte: 1, lt: 2 })).rejects.toThrow("HTTP 400");
    for (const { state } of answers) {
      expect(state.cancelled).toBe(true);
      expect(state.sent).toBeLessThan(3);
    }
  });
});
