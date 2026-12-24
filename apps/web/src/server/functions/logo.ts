import { letterheadDesignInputSchema } from "@haben/core";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  backgroundInfo,
  inspectBackgroundUpload,
  loadDesign,
  logoInfo,
  MAX_BACKGROUND_BYTES,
  MAX_LOGO_BYTES,
  removeBackground,
  removeLogo,
  saveAccentColor,
  saveBackground,
  saveDesign,
  saveLogo,
} from "../modules/stammdaten/index.ts";
import { footerPreview } from "../modules/rechnungen/index.ts";
import { authMiddleware } from "../middleware.ts";

/** Markenprofil, dessen Gestaltung die Einstellungen zeigen (#245); fehlt = Standardprofil */
const profil = z.uuid().nullable().optional();
const nurProfil = z.object({ profil }).optional();

export const getLogo = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(nurProfil)
  .handler(({ data }) => logoInfo(data?.profil));

export const getLetterheadDesign = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(nurProfil)
  .handler(({ data }) => loadDesign(undefined, data?.profil));

/** Automatische Fußzeile und Pflichtangaben für die Vorschau der Karte „Fußzeile“ */
export const getFooterPreview = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(nurProfil)
  .handler(({ data }) => footerPreview(data?.profil));

/** Das Bild kommt als Base64, wie es der Browser liest */
export const uploadLogo = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ base64: z.string().max(Math.ceil((MAX_LOGO_BYTES * 4) / 3) + 16), profil }))
  .handler(async ({ data, context }) => {
    await saveLogo(context.user.id, new Uint8Array(Buffer.from(data.base64, "base64")), data.profil);
    return { ok: true };
  });

export const deleteLogo = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(nurProfil)
  .handler(async ({ data, context }) => {
    await removeLogo(context.user.id, data?.profil);
    return { ok: true };
  });

export const getBackground = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(nurProfil)
  .handler(({ data }) => backgroundInfo(data?.profil));

export const inspectBackground = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ base64: z.string().max(Math.ceil((MAX_BACKGROUND_BYTES * 4) / 3) + 16) }))
  .handler(({ data }) => inspectBackgroundUpload(new Uint8Array(Buffer.from(data.base64, "base64"))));

export const uploadBackground = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ base64: z.string().max(Math.ceil((MAX_BACKGROUND_BYTES * 4) / 3) + 16), fallbackConfirmed: z.boolean().optional(), profil }))
  .handler(async ({ data, context }) => {
    await saveBackground(context.user.id, new Uint8Array(Buffer.from(data.base64, "base64")), data.fallbackConfirmed ?? false, data.profil);
    return { ok: true };
  });

export const deleteBackground = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(nurProfil)
  .handler(async ({ data, context }) => {
    await removeBackground(context.user.id, data?.profil);
    return { ok: true };
  });

/** Akzentfarbe des Briefkopfs; das Format prüft saveAccentColor */
export const saveAccent = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ color: z.string().max(7), profil }))
  .handler(async ({ data, context }) => {
    await saveAccentColor(context.user.id, data.color, data.profil);
    return { ok: true };
  });

/**
 * Gestaltung aus dem Vorschau-Panel und den Einstellungen; gilt für alle Belege, die ab jetzt festgeschrieben werden. Mit
 * `profil` für dieses Markenprofil (#245), sonst für das Standardprofil
 */
export const saveLetterheadDesign = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(letterheadDesignInputSchema.extend({ profil }))
  .handler(async ({ data, context }) => {
    const { profil: gewaehlt, ...design } = data;
    await saveDesign(context.user.id, design, gewaehlt);
    return { ok: true };
  });
