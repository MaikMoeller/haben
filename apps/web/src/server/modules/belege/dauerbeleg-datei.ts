import type { Dauerbeleg } from "./dauerbelege.ts";

/** Nur eine andere Datei kam neu an; dieselbe noch einmal gewählt bleibt, seit wann sie da ist. Die bisherige bleibt vermerkt */
export function neueDateiSeit(contract: { sha256?: string }, previous: Dauerbeleg) {
  const { sha256, filename, mimeType, fileAt, previousFiles } = previous;
  if (!contract.sha256 || contract.sha256 === sha256) return {};
  const bisher = sha256 ? [{ sha256, filename: filename!, mimeType: mimeType!, fileAt: fileAt?.toISOString() ?? null }] : [];
  return { fileAt: new Date(), previousFiles: [...previousFiles, ...bisher] };
}
