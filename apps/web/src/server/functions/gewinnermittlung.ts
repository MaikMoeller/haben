import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "../middleware.ts";
import { bilanzBeginnSchema, bilanzBeginnStand, bilanzEntwurf, bilanzFestschreiben, bilanzFestschreibenSchema } from "../modules/gewinnermittlung/index.ts";
import { today } from "../today.ts";

export const getBilanzbeginn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(() => bilanzBeginnStand());

export const getBilanzEntwurf = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(bilanzBeginnSchema)
  .handler(({ data }) => bilanzEntwurf(data, today()));

export const setBilanzbeginn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(bilanzFestschreibenSchema)
  .handler(({ data, context }) => bilanzFestschreiben(context.user.id, data, today()));
