import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "../middleware.ts";
import { contactNoteTextSchema, createContactNote, deleteContactNote, listContactNotes, updateContactNote } from "../modules/stammdaten/index.ts";
import { detailId } from "./schemas.ts";

/** Notizen am Kontakt (#2378), nur für den Inhaber */
// Lädt neben getContactDetail auf der Kontaktseite: Eine kaputte Adresse muss auch hier „nicht gefunden“ sein (wie getMandates)
export const getContactNotes = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(detailId)
  .handler(async ({ data }) => ({
    notes: (await listContactNotes(data)).map((note) => ({
      ...note,
      createdAt: note.createdAt.toISOString(),
      updatedAt: note.updatedAt?.toISOString() ?? null,
    })),
  }));

export const saveContactNote = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ contactId: z.uuid(), id: z.uuid().optional(), text: contactNoteTextSchema }))
  .handler(async ({ data, context }) => {
    if (data.id) await updateContactNote(context.user.id, data.id, data.text);
    else await createContactNote(context.user.id, data.contactId, data.text);
    return { ok: true };
  });

export const deleteContactNoteFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid() }))
  .handler(async ({ data, context }) => {
    await deleteContactNote(context.user.id, data.id);
    return { ok: true };
  });
