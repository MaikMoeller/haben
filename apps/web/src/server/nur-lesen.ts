import { env } from "./env.ts";

/** Derselbe Text im Banner und bei abgelehnten Änderungen, nur für angemeldete Nutzer. */
export function nurLeseHinweis(): string | null {
  const { HABEN_READONLY, HABEN_READONLY_HINWEIS } = env();
  if (!HABEN_READONLY) return null;
  return ["Diese Instanz ist nur lesbar.", HABEN_READONLY_HINWEIS].filter(Boolean).join(" ");
}

/** Auch ein GET kann schreiben, etwa die Rückleitung nach einer Freigabe bei der Bank. */
export function schreibsperre(): Response | null {
  const hinweis = nurLeseHinweis();
  return hinweis ? new Response(hinweis, { status: 403 }) : null;
}
