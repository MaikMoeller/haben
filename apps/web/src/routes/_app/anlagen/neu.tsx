import { tabTitel } from "../../../lib/tab-titel.ts";
import { elektroAvailable, germanDay, isKapitalgesellschaft, wirtschaftsjahrZu } from "@haben/core";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { AssetForm } from "../../../components/AssetForm.tsx";
import { createAssetFn } from "../../../server/functions/assets.ts";
import { getCostCenters } from "../../../server/functions/kostenstellen.ts";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { useAction } from "../../../lib/use-action.ts";

export const Route = createFileRoute("/_app/anlagen/neu")({
  loader: () => getCostCenters(),
  head: () => ({ meta: [{ title: tabTitel("Anlage übernehmen") }] }),
  component: NewAssetPage,
});

function NewAssetPage() {
  const { rechtsform, wirtschaftsjahrBeginn } = Route.useRouteContext();
  const costCenters = Route.useLoaderData();
  const navigate = useNavigate();
  const create = useServerFn(createAssetFn);
  const { busy, notice, run } = useAction();
  // Vorgabe für den ersten Tag in Haben: der Beginn des laufenden Wirtschaftsjahres (#2880)
  const jahresbeginn = wirtschaftsjahrZu(germanDay(), { beginnMonat: wirtschaftsjahrBeginn }).von;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link to="/anlagen">Anlagen</Link> › Übernahme
          </div>
          <h1>Anlage übernehmen</h1>
        </div>
      </div>
      <div className="grid-main">
        <section className="card stack" aria-labelledby="edit-heading">
          <h2 id="edit-heading">Angaben</h2>
          <AssetForm
            initial={{
              name: "",
              kind: "kfz",
              method: "linear",
              acquisitionDate: "",
              cost: 0,
              usefulLifeMonths: 72,
              degressiveRate: null,
              linearFromYear: null,
              memoValue: false,
              openingDate: jahresbeginn,
              openingBookValue: 0,
              kost1Id: null,
              kost2Id: null,
              disposalDate: null,
              disposalWithdrawal: null,
              privateUse: null,
              note: "",
            }}
            sperren={{ locked: false, privateUseLocked: false, lifeEditable: true, switchEditable: true }}
            privateUseAvailable={!isKapitalgesellschaft(rechtsform)}
            elektroOffered={elektroAvailable(rechtsform)}
            showOpening
            costCenters={costCenters}
            submitLabel="Anlage übernehmen"
            busy={busy}
            onSubmit={(values) =>
              void run(async () => {
                const result = await create({ data: values });
                await navigate({ to: "/anlagen/$id", params: { id: result.id } });
              })
            }
          />
          <NoticeBanner notice={notice} />
        </section>
        <aside className="card stack" aria-label="Hinweise">
          <h2>Aus Lexware Office übernehmen</h2>
          <p className="small" style={{ margin: 0 }}>
            Die Schnittstelle von Lexware Office liefert kein Anlagenverzeichnis. Öffne dort das Anlagenverzeichnis und übertrage je Anlage Bezeichnung,
            Anschaffungsdatum, Anschaffungskosten, Nutzungsdauer und den Buchwert zum 31.12. des letzten Jahres, das Lexware Office abgeschlossen hat. Als
            ersten Tag in Haben nimmst du den 01.01. des Folgejahres.
          </p>
          <p className="small muted" style={{ margin: 0 }}>
            Neue Anschaffungen legst du nicht hier an: Buche den Beleg mit der Kategorie „Anlagegut“, dann entsteht die Anlage mit dem Beleg. Geringwertige
            Wirtschaftsgüter aus Vorjahren sind schon voll abgeschrieben und müssen nicht übernommen werden, außer einem Fahrrad, das du weiter privat nutzt.
          </p>
        </aside>
      </div>
    </>
  );
}
