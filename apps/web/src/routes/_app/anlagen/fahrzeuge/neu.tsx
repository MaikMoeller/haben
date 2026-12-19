import { tabTitel } from "../../../../lib/tab-titel.ts";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { LeasedVehicleForm } from "../../../../components/LeasedVehicleForm.tsx";
import { NoticeBanner } from "../../../../components/NoticeBanner.tsx";
import { useAction } from "../../../../lib/use-action.ts";
import { createLeasedVehicleFn, getLeasedVehicleDefaults } from "../../../../server/functions/fahrzeuge.ts";

export const Route = createFileRoute("/_app/anlagen/fahrzeuge/neu")({
  loader: () => getLeasedVehicleDefaults(),
  head: () => ({ meta: [{ title: tabTitel("Fahrzeug erfassen") }] }),
  component: NewLeasedVehiclePage,
});

/** Gemietetes oder geleastes Fahrzeug mit Privatnutzung erfassen (#3085) */
function NewLeasedVehiclePage() {
  const { kleinunternehmer } = Route.useLoaderData();
  const navigate = useNavigate();
  const create = useServerFn(createLeasedVehicleFn);
  const { busy, notice, run } = useAction();

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link to="/anlagen">Anlagen</Link> › Gemietete und geleaste Fahrzeuge
          </div>
          <h1>Fahrzeug erfassen</h1>
        </div>
      </div>
      <div className="grid-main">
        <section className="card stack" aria-labelledby="edit-heading">
          <h2 id="edit-heading">Angaben</h2>
          <LeasedVehicleForm
            initial={null}
            locked={false}
            kleinunternehmer={kleinunternehmer}
            submitLabel="Fahrzeug erfassen"
            busy={busy}
            onSubmit={(values) =>
              void run(async () => {
                const result = await create({ data: values });
                await navigate({ to: "/anlagen/fahrzeuge/$id", params: { id: result.id } });
              })
            }
          />
          <NoticeBanner notice={notice} />
        </section>
        <aside className="card stack" aria-label="Hinweise">
          <h2>Wofür</h2>
          <p className="small muted" style={{ margin: 0 }}>
            Für Fahrzeuge, die nicht im Anlagenverzeichnis stehen, weil du sie mietest oder least, und die du auch privat fährst. Die Privatnutzung rechnet
            Haben wie bei einem eigenen Firmenwagen nach der 1-%-Regel und bucht sie zum Jahresende unter Anlagen.
          </p>
          <p className="small muted" style={{ margin: 0 }}>
            Ein eigenes Fahrzeug übernimmst du stattdessen als Anlage, mit Privatnutzung.
          </p>
        </aside>
      </div>
    </>
  );
}
