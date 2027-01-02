import { distinctVatRates } from "@haben/core";
import type { ComponentProps } from "react";
import { useLoadedState } from "../lib/use-loaded-state.ts";
import { DesignPanel, useDesignDraft } from "./DesignPanel.tsx";
import { PreviewLayout, useDocumentPreview } from "./DocumentPreview.tsx";
import { FINALIZE_HINT, FINALIZE_HINT_ID } from "./InvoiceEditorHinweise.tsx";
import { InvoiceEditorPreview } from "./InvoiceEditorPreview.tsx";
import { MarkenprofilKontext } from "./markenprofil-kontext.ts";
import { useInvoiceCopy } from "./InvoiceCopyButton.tsx";
import { InvoiceEditorActions } from "./InvoiceEditorActions.tsx";
import { previewInput } from "./invoice-editor-preview-input.ts";
import { InvoiceEditorAbschnitte } from "./InvoiceEditorAbschnitte.tsx";
import { InvoiceEditorDetails } from "./InvoiceEditorDetails.tsx";
import { InvoiceDeductsCard } from "./InvoiceDeductsCard.tsx";
import { InvoiceEditorDialogs } from "./InvoiceEditorDialogs.tsx";
import { InvoiceEditorHead } from "./InvoiceEditorHead.tsx";
import { InvoiceEditorLines } from "./InvoiceEditorLines.tsx";
import type { InvoiceEditorProps, LieferscheinBezug } from "./invoice-editor-types.ts";
import { useInvoiceEditor } from "./use-invoice-editor.ts";
import { VerlassenNachfragen } from "./VerlassenNachfragen.tsx";
import { useVertrieb } from "../lib/use-rolle.tsx";
import { KontenContext, useKonten } from "../lib/use-konten.ts";
import { istAnzahlung } from "../lib/marken-kostenstellen.ts";

export type { AbschlagOption, EditorInitial, QuoteOption } from "./invoice-editor-types.ts";
export { previewNumber } from "./invoice-editor-number.ts";

type EditorDesignPanelProps = Omit<ComponentProps<typeof DesignPanel>, "vatRates" | "layoutType"> & {
  kind: string;
  lines: readonly (Parameters<typeof distinctVatRates>[0][number] & { valid: boolean })[];
};

/** Gestaltung neben der Vorschau; Storno und Korrektur folgen dem Layout der Rechnung */
function EditorDesignPanel({ kind, lines, ...rest }: EditorDesignPanelProps) {
  return <DesignPanel {...rest} vatRates={distinctVatRates(lines.filter((l) => l.valid))} layoutType={kind === "angebot" ? "angebot" : "rechnung"} />;
}

export function InvoiceEditor(props: InvoiceEditorProps) {
  const editor = useInvoiceEditor(props);
  const { abschnitt, alreadyPaid, attachments, busy, copySource, form, format, kind, onSave, parsed, prepareCopy, quote, run, schluss, seller } = editor;
  const onCopy = useInvoiceCopy(copySource, { busy, run }, prepareCopy);
  const preview = useDocumentPreview();
  // Gestaltung und Logo des gewählten Markenprofils (#245), sonst des Standardprofils
  const profil = editor.markenprofile.find((p) => p.id === editor.letterheadProfileId);
  const designDraft = useDesignDraft(profil?.design ?? seller.design);
  const [logo, setLogo] = useLoadedState(profil ? profil.logo : (seller.logo ?? null));
  // Gestaltung, Logo und Lieferscheine sind nicht Sache von „vertrieb“ (#607)
  const vertrieb = useVertrieb();
  const konten = useKonten();

  return (
    <>
      <InvoiceEditorDialogs editor={editor} />
      <VerlassenNachfragen geaendert={editor.geaendert} />
      <InvoiceEditorHead editor={editor} preview={preview} onCopy={onCopy} />

      <PreviewLayout
        preview={preview}
        design={
          vertrieb
            ? undefined
            : {
                panel: (
                  <MarkenprofilKontext.Provider value={profil?.id ?? null}>
                    <EditorDesignPanel
                      draft={designDraft}
                      kind={kind}
                      lines={parsed}
                      logo={logo}
                      background={profil ? profil.background : (seller.background ?? null)}
                      onLogoChanged={setLogo}
                    />
                  </MarkenprofilKontext.Provider>
                ),
                onClosed: designDraft.discard,
              }
        }
        label="Vorschau"
        caption={quote ? "PDF" : format === "zugferd" ? "PDF/A-3 mit eingebettetem XML" : "XRechnung (XML) mit PDF-Sichtkopie"}
        sheet={<InvoiceEditorPreview alreadyPaid={alreadyPaid} revision={logo} design={designDraft} input={previewInput(editor)} />}
      >
        <form ref={form} id="invoice-form" className="stack" onSubmit={onSave} noValidate>
          {/* Während eine Aktion läuft, gesperrt: Nach dem Speichern baut die Seite den Editor mit dem gespeicherten Stand neu auf,
              beim ersten Speichern auf der Adresse des Entwurfs, sonst mit dem neuen `updatedAt` im `key`. Was man bis dahin
              tippt, ginge verloren (#1148) */}
          <fieldset className="stack fieldset-plain" disabled={busy}>
            <InvoiceEditorDetails editor={editor} />

            {schluss && <InvoiceDeductsCard editor={editor} />}

            {/* Ein Angebot bucht nichts, eine Anzahlung bei Bilanzierung bis zur Leistung nicht auf ein Erlöskonto: ohne Kontonummern (#4566) */}
            <KontenContext value={editor.quote || istAnzahlung(editor) ? null : konten}>
              <InvoiceEditorLines editor={editor} />

              <InvoiceEditorAbschnitte
                editor={editor}
                anhaenge={attachments?.(
                  abschnitt("anhaenge"),
                  { version: editor.shownVersion, anhang: editor.anhangLaeuft },
                  vertrieb ? null : lieferscheinBezug(editor, props.initial.contactId),
                )}
              />
            </KontenContext>

            {/* Beschreibt „Festschreiben“ für Tastatur und Handy; die Rückfrage sagt dann ausführlich, was folgt (#355) */}
            <span id={FINALIZE_HINT_ID} hidden>
              {FINALIZE_HINT}
            </span>
          </fieldset>
        </form>
      </PreviewLayout>
      <InvoiceEditorActions editor={editor} preview={preview} onCopy={onCopy} />
    </>
  );
}

type Editor = ReturnType<typeof useInvoiceEditor>;

/**
 * Was „Lieferschein anhängen“ aus dem Formular braucht: nur an einer Rechnung mit gewähltem Kunden. Ist er gewechselt und
 * noch nicht gespeichert, bittet der Dialog erst ums Speichern, weil der Server gegen den gespeicherten Kunden prüft. Die
 * Nummer des angehängten Lieferscheins wird zur Referenznummer „Lieferschein“, solange dort keine steht; gespeichert wird mit dem
 * Entwurf.
 */
function lieferscheinBezug({ kind, contactId, setReferences, touch }: Editor, gespeicherterKunde: string | null): LieferscheinBezug | null {
  if (kind !== "rechnung" || !contactId) return null;
  return {
    contactId,
    kundeGespeichert: contactId === gespeicherterKunde,
    nummerVorschlagen: (nummer) =>
      touch(setReferences)((werte) => (werte.despatchAdviceReference.trim() ? werte : { ...werte, despatchAdviceReference: nummer })),
  };
}
