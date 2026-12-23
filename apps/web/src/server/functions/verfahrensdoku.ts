import { createServerFn } from "@tanstack/react-start";
import { hatKassenbuch, loadProcedureDetails, procedureDetailsSchema, procedureDocument, saveProcedureDetails } from "../modules/verfahrensdoku/index.ts";
import { authMiddleware } from "../middleware.ts";

/** Verfahrensdokumentation aus der Instanz und die gespeicherten Angaben zum Betrieb (Einstellungen › Prüfung und Betrieb) */
export const getProcedureDocument = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => {
    const [document, details, mitKassenbuch] = await Promise.all([procedureDocument(), loadProcedureDetails(), hatKassenbuch()]);
    return { document, details, hatKassenbuch: mitKassenbuch };
  });

/** Angaben zum Betrieb speichern; jede Änderung steht im Änderungsprotokoll */
export const saveProcedureDetailsFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(procedureDetailsSchema)
  .handler(async ({ data, context }) => {
    await saveProcedureDetails(context.user.id, data);
  });
