import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { ActionBar } from "../../../components/ActionBar.tsx";
import { DAUERBELEG_FORM_ID, DauerbelegForm } from "../../../components/DauerbelegForm.tsx";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { dauerbelegFormData } from "../../../lib/dauerbeleg.ts";
import { useAction } from "../../../lib/use-action.ts";
import { getDauerbelegForm, saveDauerbeleg } from "../../../server/functions/dauerbelege.ts";

export const Route = createFileRoute("/_app/dauerbelege/neu")({
  loader: () => getDauerbelegForm(),
  head: () => ({ meta: [{ title: "Neuer Dauerbeleg · Haben" }] }),
  component: NewDauerbelegPage,
});

/** Erster Tag des nächsten Monats als Vorschlag */
function nextMonthStart(today: string): string {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  return month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
}

function NewDauerbelegPage() {
  const { suppliers, categories, kleinunternehmer, today } = Route.useLoaderData();
  const { rechtsform } = Route.useRouteContext();
  const navigate = useNavigate();
  const save = useServerFn(saveDauerbeleg);
  const { busy, notice, run } = useAction();
  // Oben und am Handy in der Leiste unten (DESIGN.md, Beleg-Editoren)
  const anlegen = (
    <button type="submit" form={DAUERBELEG_FORM_ID} className="btn btn-primary" disabled={busy}>
      Dauerbeleg anlegen
    </button>
  );
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link to="/dauerbelege">Dauerbelege</Link> › Neu
          </div>
          <h1>Neuer Dauerbeleg</h1>
        </div>
        <div className="actions editor-actions">{anlegen}</div>
      </div>
      <NoticeBanner notice={notice} />
      <DauerbelegForm
        initial={{
          name: "",
          supplierName: "",
          supplierUstId: "",
          supplierContactId: null,
          reference: "",
          payment: "bank",
          amounts: [{ taxRate: 0, net: 0, tax: 0, category: "" }],
          taxShown: false,
          kleinbetrag: false,
          note: "",
          recurrence: "P1M",
          nextDate: nextMonthStart(today),
          endDate: null,
          dueDays: 0,
        }}
        suppliers={suppliers}
        categories={categories}
        kleinunternehmer={kleinunternehmer}
        rechtsform={rechtsform}
        isNew
        busy={busy}
        run={run}
        onSubmit={async (values, file) => {
          const result = await save({ data: dauerbelegFormData(null, values, file) });
          await navigate({ to: "/dauerbelege/$id", params: { id: result.id } });
        }}
      />
      <ActionBar>{anlegen}</ActionBar>
    </>
  );
}
