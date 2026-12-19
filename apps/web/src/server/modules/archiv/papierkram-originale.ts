import { readEInvoice } from "@haben/dokumente";
import { and, eq, inArray } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { schema } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { MAX_DOCUMENT_SIZE } from "../../grenzen.ts";
import { sniff } from "../../storage.ts";
import { latestFileStates, recordFileState } from "./dateistand.ts";
import { attachVoucherFiles, type LegacyOriginalFile } from "./legacy-store.ts";

type Upload = Pick<LegacyOriginalFile, "filename" | "bytes">;

async function originalFile(upload: Upload): Promise<LegacyOriginalFile> {
  const kind = sniff(upload.bytes);
  if (!kind || upload.bytes.byteLength > MAX_DOCUMENT_SIZE) throw new UserError("Wähle ein Original als PDF, Bild oder E-Rechnungs-XML mit höchstens 20 MB.");
  const role = kind.kind === "pdf" || kind.kind === "xml" ? kind.kind : "anhang";
  const file = { ...upload, role, mimeType: kind.mimeType, sourceFileId: null } satisfies LegacyOriginalFile;
  if (role === "xml" && !(await readEInvoice(file).catch(() => null))) throw new UserError("Das XML ist keine lesbare E-Rechnung.");
  return file;
}

/** Originaldateien nachreichen und die Sichtprüfung gegebenenfalls als eigenen Dateistand festhalten. */
export async function attachPapierkramOriginal(actor: string, voucherId: string, upload: Upload | null, confirmed: boolean) {
  if (!upload && !confirmed) throw new UserError("Wähle eine Originaldatei oder bestätige den geprüften Dateistand.");
  const file = upload ? await originalFile(upload) : null;
  const voucherTable = schema.lexofficeVouchers;
  const files = schema.lexofficeVoucherFiles;
  return withActor(actor, async (tx) => {
    const [voucher] = await tx
      .select({ direction: voucherTable.direction })
      .from(voucherTable)
      .where(and(eq(voucherTable.id, voucherId), eq(voucherTable.source, "papierkram")))
      .for("update");
    if (!voucher) throw new UserError("Papierkram-Beleg nicht gefunden.");

    const state = (await latestFileStates([voucherId], tx)).get(voucherId);
    if (state !== "abruf_fehlgeschlagen" && state !== "anhang_fehlt") return { added: false, complete: state === "nachgeladen" };

    if (confirmed && !(file && (voucher.direction === "ausgabe" || file.role === "pdf"))) {
      const originalRole = voucher.direction === "einnahme" ? eq(files.role, "pdf") : inArray(files.role, ["pdf", "anhang", "xml"]);
      const [present] = await tx
        .select({ id: files.id })
        .from(files)
        .where(and(eq(files.voucherId, voucherId), originalRole))
        .limit(1);
      if (!present)
        throw new UserError(voucher.direction === "einnahme" ? "Das Original-PDF fehlt noch." : "Ein Original als PDF, Bild oder E-Rechnungs-XML fehlt noch.");
    }

    const added = file ? (await attachVoucherFiles(tx, voucherId, [file])) > 0 : false;
    if (!confirmed) return { added, complete: false };
    await recordFileState(
      tx,
      voucherId,
      {
        state: "nachgeladen",
        role: null,
        sourceFileId: null,
        message: "Die Vollständigkeit der archivierten Originaldateien wurde anhand des Papierkram-Bestands bestätigt.",
      },
      { actor, importId: null },
    );
    return { added, complete: true };
  });
}
