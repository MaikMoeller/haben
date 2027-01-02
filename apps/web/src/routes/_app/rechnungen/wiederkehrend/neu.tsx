import { tabTitel } from "../../../../lib/tab-titel.ts";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { z } from "zod/mini";
import { useDocumentPreview } from "../../../../components/DocumentPreview.tsx";
import { PreviewButton } from "../../../../components/PreviewButton.tsx";
import { RECURRING_FORM_ID, RecurringForm } from "../../../../components/RecurringForm.tsx";
import { getQuoteTemplate, getRecurringForm, saveRecurring } from "../../../../server/functions/recurring.ts";
import { NoticeBanner } from "../../../../components/NoticeBanner.tsx";
import { referenzWerte } from "../../../../lib/referenzen.ts";
import { useAction } from "../../../../lib/use-action.ts";
import { LEERE_LAUFZEIT } from "../../../../lib/vertragslaufzeit.ts";
import { kalenderjahrZeitraum, kalenderjahr } from "@haben/core";

export const Route = createFileRoute("/_app/rechnungen/wiederkehrend/neu")({
  // ?angebot=<id>: laufende Positionen eines angenommenen Angebots übernehmen (#4218)
  validateSearch: z.object({ angebot: z.optional(z.uuid()) }),
  loaderDeps: ({ search }) => search,
  loader: async ({ deps }) => ({ ...(await getRecurringForm()), angebot: deps.angebot ? await getQuoteTemplate({ data: deps.angebot }) : null }),
  head: () => ({ meta: [{ title: tabTitel("Neue wiederkehrende Rechnung") }] }),
  component: NewRecurringPage,
});

/** Erster Tag des nächsten Monats als Vorschlag */
function nextMonthStart(today: string): string {
  const year = kalenderjahr(today);
  const month = Number(today.slice(5, 7));
  return month === 12 ? kalenderjahrZeitraum(year + 1).von : `${year}-${String(month + 1).padStart(2, "0")}-01`;
}

function NewRecurringPage() {
  const { contacts, textBlocks, units, articles, defaults, today, kostenstellen, markenprofile, contactPersons, angebot } = Route.useLoaderData();
  const navigate = useNavigate();
  const save = useServerFn(saveRecurring);
  const { busy, notice, run } = useAction();
  const preview = useDocumentPreview();
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link to="/rechnungen/wiederkehrend">Wiederkehrende Rechnungen</Link> › Neu
          </div>
          <h1>Neue Vorlage</h1>
        </div>
        <div className="actions editor-actions">
          <PreviewButton preview={preview} />
          <button type="submit" form={RECURRING_FORM_ID} className="btn btn-primary" disabled={busy}>
            Vorlage anlegen
          </button>
        </div>
      </div>
      <NoticeBanner notice={notice} />
      {angebot && <AngebotHinweis angebot={angebot} />}
      <RecurringForm
        initial={{
          name: "",
          active: true,
          contactId: "",
          format: defaults.format,
          paymentTermDays: defaults.paymentTermDays,
          intro: "",
          note: "",
          propertyRetention: false,
          ...referenzWerte({}),
          groupedNumbering: false,
          taxTreatment: defaults.kleinunternehmer ? "kleinunternehmer" : "regulaer",
          taxDetails: null,
          exemptionReason: "",
          priceMode: "netto",
          lines: [{ description: "", detail: "", quantity: 1000, unit: "Psch.", unitPrice: 0, taxRate: defaults.kleinunternehmer ? 0 : 1900 }],
          recurrence: "P1M",
          nextDate: nextMonthStart(today),
          anchorDay: 1,
          endDate: null,
          servicePeriod: "laufend",
          mode: "entwurf",
          sendByMail: false,
          paymentMethod: "ueberweisung",
          letterheadProfileId: null,
          contactPersonId: null,
          laufzeit: LEERE_LAUFZEIT,
          ...angebot?.vorlage,
        }}
        contacts={contacts}
        contactPersons={contactPersons}
        textBlocks={textBlocks}
        units={units}
        articles={articles}
        kostenstellen={kostenstellen}
        markenprofile={markenprofile}
        kleinunternehmer={defaults.kleinunternehmer}
        busy={busy}
        run={run}
        preview={preview}
        onSubmit={async (values) => {
          const result = await save({ data: { id: null, recurring: { ...values, ...(angebot ? { quoteId: angebot.quoteId } : {}) } } });
          await navigate({ to: "/rechnungen/wiederkehrend/$id", params: { id: result.id } });
        }}
      />
    </>
  );
}

/** Was das Anlegen am Angebot bewirkt und was Haben aus ihm übernimmt (#4218) */
function AngebotHinweis({ angebot }: { angebot: Awaited<ReturnType<typeof getQuoteTemplate>> }) {
  const { minTerm, notice } = angebot.laufzeit;
  return (
    <p className="small muted">
      Aus Angebot{" "}
      <Link to="/angebote/$id" params={{ id: angebot.quoteId }}>
        {angebot.number}
      </Link>
      . Mit dem Anlegen gilt es als angenommen.
      {minTerm && notice && " Mindestlaufzeit und Kündigungsfrist des Angebots setzt Haben ab dem ersten Termin, wenn du unten keine Laufzeit einträgst."}
      {minTerm !== notice && " Das Angebot nennt nur eines von Mindestlaufzeit und Kündigungsfrist; trage die Laufzeit unten selbst ein."}
    </p>
  );
}
