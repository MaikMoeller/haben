import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "../middleware.ts";
import { confirmArchivQuote, copyArchivQuote, decideArchivQuote } from "../modules/archiv/index.ts";
import { today } from "../today.ts";

export const decideImportedQuote = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid(), decision: z.enum(["accepted", "declined"]) }))
  .handler(({ data, context }) => decideArchivQuote(context.user.id, data.id, data.decision));

export const copyImportedQuote = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.uuid())
  .handler(({ data, context }) => copyArchivQuote(context.user.id, data, today()));

export const confirmImportedQuote = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid(), selected: z.array(z.int().min(1).max(200)).max(200), contactId: z.uuid().nullable() }))
  .handler(({ data, context }) => confirmArchivQuote(context.user.id, data.id, today(), data.selected, data.contactId));
