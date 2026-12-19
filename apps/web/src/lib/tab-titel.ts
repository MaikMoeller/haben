import { produktname } from "./produktname.ts";

export function tabTitel(seite?: string): string {
  return seite === undefined ? produktname() : `${seite} · ${produktname()}`;
}
