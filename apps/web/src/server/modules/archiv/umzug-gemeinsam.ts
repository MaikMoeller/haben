import { reportInternalError, UserError, userMessage } from "../../errors.ts";
import type { LegacyVoucher } from "@haben/import";
import { sniff } from "../../storage.ts";

export class LexofficeError extends UserError {}
export function progressMessage(error: unknown): string {
  const message = userMessage(error);
  return message ?? reportInternalError("Lexware-Office-Abruf", error);
}
export function fallbackName(voucher: Pick<LegacyVoucher, "number" | "lexofficeId">, role: "pdf" | "xml" | "anhang", bytes: Uint8Array): string {
  const base = (voucher.number || voucher.lexofficeId).replace(/[^\w.-]+/g, "_");
  const kind = sniff(bytes)?.kind;
  const extension = role === "xml" ? "xml" : kind === "jpeg" ? "jpg" : (kind ?? "pdf");
  return `${base}.${extension}`;
}

/** Postgres speichert weder ein Nullbyte noch in jsonb ein halbes Surrogatpaar: Eines in Text oder offenem Punkt ließe den Lauf auf „läuft“ stehen */
export const storableText = <T>(source: T): T =>
  JSON.parse(
    JSON.stringify(source, (_key, value: unknown) => (typeof value === "string" ? value.replaceAll("\u0000", "").replace(/\p{Surrogate}/gu, "\ufffd") : value)),
  );
