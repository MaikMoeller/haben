import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { UserError } from "../errors.ts";
import { MAX_DOCUMENT_SIZE } from "../grenzen.ts";
import { authMiddleware } from "../middleware.ts";
import {
  auszugAendern,
  auszugAendernSchema,
  auszugAnlegen,
  auszugAnlegenSchema,
  auszugFestschreiben,
  auszugKandidaten,
  auszugListe,
  auszugLoeschen,
  auszugStornieren,
  listAccounts,
} from "../modules/bank/index.ts";
import { formDateien } from "../teil-upload.ts";

/* Kontoauszüge als Datei (#2546): hochladen, Umsätze wählen, festschreiben und stornieren */

export const getKontoauszuege = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ konto: z.uuid().optional() }))
  .handler(async ({ data }) => {
    const accounts = (await listAccounts()).map((a) => ({ id: a.id, name: a.name }));
    const accountId = (accounts.find((a) => a.id === data.konto) ?? accounts[0])?.id ?? null;
    const auszuege = accountId ? await auszugListe(accountId) : [];
    return {
      accounts,
      accountId,
      auszuege: auszuege.map((a) => ({ ...a, lockedAt: a.lockedAt?.toISOString() ?? null, cancelledAt: a.cancelledAt?.toISOString() ?? null })),
    };
  });

export const getAuszugKandidaten = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ accountId: z.uuid(), von: z.iso.date(), bis: z.iso.date(), statementId: z.uuid().nullable() }))
  .handler(({ data }) => auszugKandidaten(data.accountId, { von: data.von, bis: data.bis }, data.statementId));

export const auszugAnlegenFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((data: unknown) => {
    if (!(data instanceof FormData)) throw new UserError("FormData erwartet");
    const [file] = formDateien(data, "file");
    if (!(file instanceof File)) throw new UserError("Keine Datei ausgewählt.");
    if (file.size > MAX_DOCUMENT_SIZE) throw new UserError("Die Datei ist größer als 20 MB.");
    return { file, angaben: auszugAnlegenSchema.parse(JSON.parse(String(data.get("angaben")))) };
  })
  .handler(async ({ data, context }) =>
    auszugAnlegen(context.user.id, data.angaben, { bytes: new Uint8Array(await data.file.arrayBuffer()), filename: data.file.name }),
  );

export const auszugAendernFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(auszugAendernSchema)
  .handler(async ({ data, context }) => {
    await auszugAendern(context.user.id, data);
    return { ok: true };
  });

const auszugId = z.object({ id: z.uuid() });

export const auszugLoeschenFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(auszugId)
  .handler(async ({ data, context }) => {
    await auszugLoeschen(context.user.id, data.id);
    return { ok: true };
  });

export const auszugFestschreibenFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(auszugId)
  .handler(async ({ data, context }) => {
    await auszugFestschreiben(context.user.id, data.id);
    return { ok: true };
  });

export const auszugStornierenFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(auszugId)
  .handler(async ({ data, context }) => {
    await auszugStornieren(context.user.id, data.id);
    return { ok: true };
  });
