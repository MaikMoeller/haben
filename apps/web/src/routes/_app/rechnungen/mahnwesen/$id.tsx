import { tabTitel } from "../../../../lib/tab-titel.ts";
import { belegartWorte, DUNNING_LEVELS } from "@haben/core";
import { Link, createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, useEffect, useState } from "react";
import { ActionBar } from "../../../../components/ActionBar.tsx";
import { DesignPanel, useDesignDraft } from "../../../../components/DesignPanel.tsx";
import { MarkenprofilKontext } from "../../../../components/markenprofil-kontext.ts";
import { PreviewLayout, useDocumentPreview } from "../../../../components/DocumentPreview.tsx";
import { ActionBarPreviewButton, PreviewButton } from "../../../../components/PreviewButton.tsx";
import { DunningSheet } from "../../../../components/DunningSheet.tsx";
import { type ActionMenuItem, MoreActionsMenu } from "../../../../components/MoreActionsMenu.tsx";
import { NoticeBanner } from "../../../../components/NoticeBanner.tsx";
import { saveBase64File } from "../../../../lib/download.ts";
import { useAction } from "../../../../lib/use-action.ts";
import { useFokusNachSperre } from "../../../../lib/use-fokus-nach-sperre.ts";
import { useLoadedState } from "../../../../lib/use-loaded-state.ts";
import { createDunningFn, dunningDraftPdfFn, getDunningDraft } from "../../../../server/functions/dunning.ts";
import { ClaimCard, DunningDataCard } from "./-dunning-cards.tsx";
import { CREATE_HINT, CREATE_HINT_ID, CreateDunningDialog } from "./-dunning-confirm.tsx";
import { useDunningForm } from "./-dunning-form.ts";

export const Route = createFileRoute("/_app/rechnungen/mahnwesen/$id")({
  loader: ({ params }) => getDunningDraft({ data: params.id }),
  head: ({ loaderData }) => ({ meta: [{ title: tabTitel(`Mahnung zu ${loaderData?.invoice.number ?? ""}`) }] }),
  component: NewDunningPage,
});

const FORM_ID = "dunning-form";

function NewDunningPage() {
  const draft = Route.useLoaderData();
  const form = useDunningForm(draft);
  const { busy, notice, confirm, onSubmit, onDraftPdf } = useDunningActions(draft.invoice, form);
  const preview = useDocumentPreview();
  const designDraft = useDesignDraft(draft.design);
  const [logo, setLogo] = useLoadedState(draft.logo);
  const { label } = DUNNING_LEVELS[form.level];

  const menu: ActionMenuItem[] = [{ key: "pdf", label: "Entwurf als PDF herunterladen", icon: "invoice", disabled: busy, onSelect: onDraftPdf }];
  // In der Leiste am Handy ist für die Stufe kein Platz, sie steht dort nur im Titel; `data-action` verbindet beide Knöpfe
  const createButton = (text: string) => (
    <button type="submit" form={FORM_ID} className="btn btn-primary" data-action="create" title={CREATE_HINT} aria-describedby={CREATE_HINT_ID} disabled={busy}>
      {text}
    </button>
  );

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link to="/rechnungen/mahnwesen">Mahnwesen</Link> › {belegartWorte(draft.invoice.documentType).wort} {draft.invoice.number}
          </div>
          <h1>{label}</h1>
        </div>
        <div className="actions editor-actions">
          <PreviewButton preview={preview} />
          {createButton(`${label} erstellen`)}
          <span id={CREATE_HINT_ID} hidden>
            {CREATE_HINT}
          </span>
          <MoreActionsMenu items={menu} />
        </div>
      </div>
      <NoticeBanner notice={notice} />
      <PreviewLayout
        preview={preview}
        design={{
          panel: (
            // Gestaltung und Logo gehören zum Markenprofil der Rechnung (#245)
            <MarkenprofilKontext.Provider value={draft.profil}>
              <DesignPanel
                draft={designDraft}
                vatRates={0}
                positions={false}
                logo={logo}
                background={draft.background}
                onLogoChanged={setLogo}
                layoutType="mahnung"
              />
            </MarkenprofilKontext.Provider>
          ),
          onClosed: designDraft.discard,
        }}
        label="Vorschau"
        caption="PDF"
        sheet={
          <DunningSheet input={form.input} logo={logo} draft={designDraft} claim={[draft.invoice.open, draft.invoice.customer, draft.baseRate, draft.date]} />
        }
      >
        <form ref={form.form} id={FORM_ID} className="stack" aria-label="Mahnung" onSubmit={onSubmit} noValidate>
          {/* Gesperrt bis zum neuen Stand: Sonst käme eine Eingabe ungeprüft in die erneute Rückfrage */}
          <fieldset className="stack fieldset-plain" disabled={busy}>
            <DunningDataCard draft={draft} form={form} />
            <ClaimCard draft={draft} form={form} />
          </fieldset>
        </form>
      </PreviewLayout>
      {/* Am Handy: ⋯ links wie am Beleg, die Hauptaktion rechts */}
      <ActionBar>
        <MoreActionsMenu items={menu} />
        <ActionBarPreviewButton preview={preview} />
        {createButton("Erstellen")}
      </ActionBar>
      {confirm.open && <CreateDunningDialog draft={draft} form={form} changed={confirm.changed} onConfirm={confirm.onConfirm} onClose={confirm.onClose} />}
    </>
  );
}

/** Entwurf als PDF und Erstellen, beide erst nach der Prüfung der Felder; Erstellen fragt danach nach */
function useDunningActions({ id: invoiceId, customer }: { id: string; customer: string }, { amounts, check, input }: ReturnType<typeof useDunningForm>) {
  const navigate = useNavigate();
  const router = useRouter();
  const create = useServerFn(createDunningFn);
  const draftPdf = useServerFn(dunningDraftPdfFn);
  const { busy, notice, run } = useAction();
  useFokusNachSperre(busy);
  const [confirming, setConfirming] = useState(false);
  const [changed, setChanged] = useState(false);

  // Erneut fragen erst, wenn der Knopf wieder frei ist: Nur dann bekommt er nach „Abbrechen“ den Fokus zurück.
  // Vorher prüfen, denn mit dem neuen Stand kann die Frist verstrichen sein. `check` rendert sofort, das geht erst nach dem Effekt
  useEffect(() => {
    if (!changed || busy || confirming) return;
    const timer = setTimeout(() => (check() ? setConfirming(true) : setChanged(false)));
    return () => clearTimeout(timer);
  });

  // Prüfausdruck mit dem Vermerk ENTWURF; gespeichert wird nichts, die Stufe bleibt frei
  function onDraftPdf() {
    if (!check()) return;
    void run(async () => saveBase64File(await draftPdf({ data: input }), "application/pdf"));
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (check()) setConfirming(true);
  }

  function onClose() {
    setConfirming(false);
    setChanged(false);
  }

  function onConfirm() {
    void run(async () => {
      const result = await create({ data: { ...input, confirmed: { total: amounts.total, customer } } });
      if (!result.id) {
        // Inzwischen kam etwa eine Teilzahlung, oder der Kunde heißt anders: neuen Stand laden, die eigenen Texte bleiben, und mit ihm erneut fragen
        await router.invalidate({ sync: true });
        setChanged(true);
        return;
      }
      window.open(`/api/mahnung/${result.id}`, "_blank", "noopener");
      await navigate({ to: "/rechnungen/$id", params: { id: invoiceId } });
    });
  }

  return { busy, notice, confirm: { open: confirming, changed, onConfirm, onClose }, onSubmit, onDraftPdf };
}
