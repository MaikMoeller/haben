import type { AsyncLocalStorage } from "node:async_hooks";

/*
 * Server Functions im Test mit der echten Kette von TanStack Start (`__executeServer`: globale Funktions-Middleware aus
 * start.ts, authMiddleware/readMiddleware, Validator, Handler). Ersetzt ist nur, was sonst der Compiler von TanStack Start
 * erledigt: Er übergibt `handler` den Rumpf als zweites Argument. HTTP-Hülle (Seroval, CSRF, Auflösung der Funktions-ID)
 * läuft hier nicht mit. Der Test ersetzt dafür das Anlegen in @tanstack/react-start per vi.mock durch `mitRumpf`.
 */

type Kette = Record<"middleware" | "validator" | "handler", (...args: unknown[]) => unknown>;

const kompiliert = (kette: Kette): Kette => ({
  middleware: (m) => kompiliert(kette.middleware(m) as Kette),
  validator: (v) => kompiliert(kette.validator(v) as Kette),
  handler: (rumpf) =>
    kette.handler(async () => {
      throw new Error("Aufruf wie im Browser, nicht im Test");
    }, rumpf),
});

/** Die Funktion von TanStack Start, die eine Server Function anlegt, so umhüllt, dass deren Rumpf im Test läuft */
export const mitRumpf =
  <O>(anlegen: (options: O) => unknown) =>
  (options: O) =>
    kompiliert(anlegen(options) as Kette);

export type Antwort = { result?: unknown; error?: Error };
export type ServerFn = { __executeServer: (options: { data?: unknown; context?: unknown; method: string }) => Promise<Antwort> };

const speicher = (name: string) => (globalThis as unknown as Record<symbol, AsyncLocalStorage<unknown>>)[Symbol.for(`tanstack-start:${name}`)]!;

/** Ruft eine Server Function wie eine Anfrage des Browsers auf; `startOptions` kommt aus `startInstance.getOptions()` */
export async function serverFnAufrufen(
  fn: ServerFn,
  {
    method,
    headers,
    data,
    context,
    startOptions,
  }: { method: "GET" | "POST"; headers: Record<string, string>; data?: unknown; context?: unknown; startOptions: unknown },
) {
  const request = new Request("http://localhost:3000/_serverFn/test", { method, headers });
  const event = { request, requestUrl: new URL(request.url), responseState: undefined as { status?: number } | undefined };
  const antwort = await speicher("event-storage").run(event, () =>
    speicher("start-storage-context").run({ request, startOptions, contextAfterGlobalMiddlewares: {}, handlerType: "serverFn" }, () =>
      fn.__executeServer({ data, context, method }),
    ),
  );
  return { ...antwort, status: event.responseState?.status ?? 200 };
}
