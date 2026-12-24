import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "../middleware.ts";
import { takeOverSevdeskTextBlocks } from "../modules/archiv/index.ts";

/** Gewählte Kopf- und Fußtexte aus sevDesk als Textbausteine anlegen (#3775); die Vorschau kommt mit getMigration */
export const takeOverSevdeskTextBlockList = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ sevIds: z.array(z.string().min(1).max(40)).min(1).max(2000) }))
  .handler(async ({ data, context }) => takeOverSevdeskTextBlocks(context.user.id, data.sevIds));
