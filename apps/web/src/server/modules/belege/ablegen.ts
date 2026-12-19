import { and, eq, isNull } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { schema, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { DocumentError } from "./document-error.ts";
import type { Document } from "./documents.ts";
import { lockOpen } from "./beleg-speichern.ts";
import { ABLEGEN_GRUND, GUTSCHRIFT_GRUND, inVorlageLautKi, vorlagenZumSha } from "./vorlagegrundlage.ts";

/*
 * Vorlagegrundlagen am Beleg (#3298): Löschsperre für Originale mit hängender Vorlage und „Ablegen — kein Buchungsbeleg“
 * samt Rückgängig. Eigene Datei, weil documents.ts an der 400-Zeilen-Grenze steht.
 */

/** Ein Original, dessen Datei an einer Vorlage hängt, gehört zur Vorlage und lässt sich nicht löschen (Entscheidung 6) */
export async function pruefeLoeschbar(tx: Tx, doc: Pick<Document, "sha256" | "recurringDocumentId">): Promise<void> {
  if (doc.recurringDocumentId !== null) return;
  const vorlagen = await vorlagenZumSha(doc.sha256, tx);
  if (vorlagen.length === 0) return;
  const namen = vorlagen.map((v) => `„${v.name}“`).join(", ");
  throw new UserError(`Der Beleg gehört zur Vorlage ${namen}. Lösche zuerst die Vorlage oder ersetze die Anlage.`);
}

/**
 * „Ablegen — kein Buchungsbeleg“ (#3298, Entscheidung 5): nur Originale, nur aus `neu`, nur solange weder abgelegt noch
 * in eine Vorlage übernommen. `status` bleibt `neu`; die Positionen bleiben gespeichert und werden nur ausgeblendet.
 */
export async function ablegenDocument(actor: string, id: string, grund?: string | null): Promise<void> {
  await withAblegen(actor, id, async (tx, doc) => {
    if (doc.abgelegtAm) throw new DocumentError("Der Beleg ist schon abgelegt.");
    if (await inVorlageLautKi(id, tx)) throw new DocumentError("Der Beleg ist in eine Vorlage übernommen und wird über den Dauerbeleg gebucht.");
    const freitext = grund?.trim().slice(0, 200);
    await tx
      .update(schema.documents)
      .set({ abgelegtAm: new Date(), abgelegtGrund: freitext ? `${ABLEGEN_GRUND}: ${freitext}` : ABLEGEN_GRUND, updatedAt: new Date() })
      .where(eq(schema.documents.id, id));
  });
}

/** „Ablegen rückgängig“ (#3298): leert die beiden Spalten; die gespeicherten Positionen stehen wieder zur Verfügung */
export async function ablegenZuruecknehmen(actor: string, id: string): Promise<void> {
  await withAblegen(actor, id, async (tx, doc) => {
    if (!doc.abgelegtAm) throw new DocumentError("Der Beleg ist nicht abgelegt.");
    // Eine übernommene Gutschrift bleibt abgelegt: Die Ausgangsrechnung besteht, ein Zurücknehmen machte den Beleg doppelt buchbar
    if (doc.abgelegtGrund === GUTSCHRIFT_GRUND)
      throw new DocumentError("Der Beleg ist als Gutschrift übernommen; das lässt sich nicht zurücknehmen. Die Ausgangsrechnung bleibt bestehen.");
    await tx.update(schema.documents).set({ abgelegtAm: null, abgelegtGrund: null, updatedAt: new Date() }).where(eq(schema.documents.id, id));
  });
}

/**
 * Eine erhaltene Gutschrift ist als Ausgangsrechnung übernommen (#2584): Der Beleg bleibt als Original erhalten, gilt aber
 * nicht mehr als Buchungsbeleg. Gilt für alle offenen Belege mit derselben Datei; ein schon gebuchter bleibt, wie er ist.
 */
export async function gutschriftUebernommen(tx: Tx, sha256: string): Promise<void> {
  await tx
    .update(schema.documents)
    // Der Hinweis „Übernimm sie als Ausgangsrechnung“ ist mit der Übernahme erledigt; die Erkennung bleibt in `extraction`
    .set({ abgelegtAm: new Date(), abgelegtGrund: GUTSCHRIFT_GRUND, extractionError: null, updatedAt: new Date() })
    .where(and(eq(schema.documents.sha256, sha256), eq(schema.documents.status, "neu"), isNull(schema.documents.abgelegtAm)));
}

/** Gemeinsame Sperren: nur ungebuchte Originale, die noch `neu` sind (Termin-Belege sind Buchungskandidaten) */
async function withAblegen(actor: string, id: string, arbeit: (tx: Tx, doc: Document) => Promise<void>): Promise<void> {
  await withActor(actor, async (tx) => {
    const doc = await lockOpen(tx, id);
    if (doc.status !== "neu") throw new DocumentError("Ablegen geht nur bei Belegen, die noch nicht gebucht sind.");
    if (doc.recurringDocumentId !== null) {
      throw new DocumentError("Ein Termin-Beleg eines Dauerbelegs lässt sich nicht ablegen; er bleibt Buchungskandidat.");
    }
    await arbeit(tx, doc);
  });
}
