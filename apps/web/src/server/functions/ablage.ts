import { createServerFn } from "@tanstack/react-start";
import { requireFreshLogin } from "../frische-anmeldung.ts";
import { archiveTargetChanged, archiveTargetSchema, deleteArchiveTarget, deliverDocuments, saveArchiveTarget } from "../modules/ablage/index.ts";
import { authMiddleware } from "../middleware.ts";

export const saveArchiveTargetFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(archiveTargetSchema)
  .handler(async ({ data, context }) => {
    if (await archiveTargetChanged(data))
      requireFreshLogin(context.user.signedInAt, "Adresse, Kopfzeile, Zusatzfelder oder Eingangsdokumente der Ablage änderst du");
    await saveArchiveTarget(context.user.id, data);
    return { ok: true };
  });

export const removeArchiveTarget = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await deleteArchiveTarget(context.user.id);
    return { ok: true };
  });

/** Jetzt übertragen, auch Dokumente nach vielen Fehlversuchen */
export const deliverArchiveNow = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => deliverDocuments(context.user.id, true));
