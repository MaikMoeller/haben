import { z } from "zod";
import { env } from "../../env.ts";
import type { McpAccess, TokenScope } from "./tokens.ts";

/*
 * Bausteine der Werkzeuge (tools.ts und die Dateien daneben): Form eines Werkzeugs, Beträge in Euro, Links in Haben und das
 * Jahr als Eingabe.
 *
 * Kein Werkzeug gibt Zertifikat, PIN, API-Schlüssel, Zugangsdaten oder Steuer-ID aus.
 */

interface McpToolBase<Shape extends z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  scope: TokenScope;
  input: Shape;
}

/** Liest nur; server.ts lässt es in einer Transaktion laufen, die nicht schreiben kann */
export interface McpTool<Shape extends z.ZodRawShape = z.ZodRawShape> extends McpToolBase<Shape> {
  run: (args: z.infer<z.ZodObject<Shape>>, context: ToolContext) => Promise<unknown>;
}

/**
 * Schreibt (#3885) und braucht ein eigenes Recht. Ein doppelter Aufruf darf nichts doppelt anlegen: Clients wiederholen
 * ihn nach einem Verbindungsabbruch.
 */
export interface McpWriteTool<Shape extends z.ZodRawShape = z.ZodRawShape> extends McpToolBase<Shape> {
  /** „aendern“ überschreibt Vorhandenes; Clients fragen dann eher nach (destructiveHint) */
  schreibt: "anlegen" | "aendern";
  /** Spricht dabei mit einem fremden Dienst, etwa der Bank (openWorldHint) */
  fremdsystem?: true;
  run: (args: z.infer<z.ZodObject<Shape>>, context: WriteToolContext) => Promise<unknown>;
}

export interface ToolContext {
  /** Heutiges Datum in Deutschland, JJJJ-MM-TT */
  today: string;
}

export interface WriteToolContext extends ToolContext {
  /** Der Zugang, für den geschrieben wird */
  access: McpAccess;
}

export const euro = (cents: number) => Math.round(cents) / 100;
export const link = (path: string) => `${env().BETTER_AUTH_URL.replace(/\/$/, "")}${path}`;

export const yearSchema = z.number().int().min(2000).max(2100);

export function tool<Shape extends z.ZodRawShape>(definition: McpTool<Shape>): McpTool {
  return definition as unknown as McpTool;
}

export function writeTool<Shape extends z.ZodRawShape>(definition: McpWriteTool<Shape>): McpWriteTool {
  return definition as unknown as McpWriteTool;
}
