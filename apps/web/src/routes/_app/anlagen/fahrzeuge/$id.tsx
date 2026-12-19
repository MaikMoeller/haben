import { tabTitel } from "../../../../lib/tab-titel.ts";
import { CAR_DRIVES, formatEuro } from "@haben/core";
import { Link, createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { ConfirmDialog } from "../../../../components/ConfirmDialog.tsx";
import { LeasedVehicleForm } from "../../../../components/LeasedVehicleForm.tsx";
import { NoticeBanner } from "../../../../components/NoticeBanner.tsx";
import { ScrollBox } from "../../../../components/ScrollTable.tsx";
import { Status } from "../../../../components/Status.tsx";
import { formatDate } from "../../../../lib/format.ts";
import { useAction } from "../../../../lib/use-action.ts";
import { deleteLeasedVehicleFn, getLeasedVehicleDetail, updateLeasedVehicleFn } from "../../../../server/functions/fahrzeuge.ts";

export const Route = createFileRoute("/_app/anlagen/fahrzeuge/$id")({
  loader: ({ params }) => getLeasedVehicleDetail({ data: params.id }),
  head: ({ loaderData }) => ({ meta: [{ title: tabTitel(loaderData?.vehicle.name ?? "Fahrzeug") }] }),
  component: LeasedVehiclePage,
});

/** Gemietetes oder geleastes Fahrzeug (#3085): gebuchte Jahre und Angaben */
function LeasedVehiclePage() {
  const { vehicle, years, kleinunternehmer } = Route.useLoaderData();
  const router = useRouter();
  const update = useServerFn(updateLeasedVehicleFn);
  const { busy, notice, run } = useAction();
  const booked = years.length > 0;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link to="/anlagen">Anlagen</Link> › Gemietete und geleaste Fahrzeuge
          </div>
          <h1>{vehicle.name}</h1>
        </div>
        {!booked && <DeleteVehicle vehicle={vehicle} busy={busy} run={run} />}
      </div>
      <NoticeBanner notice={notice} />

      <div className="grid-main">
        <section className="card stack" aria-labelledby="jahre-heading">
          <h2 id="jahre-heading">Gebuchte Jahre</h2>
          <p className="small muted" style={{ margin: 0 }}>
            {CAR_DRIVES[vehicle.drive]} · Listenpreis {formatEuro(vehicle.listPrice)} · ab {formatDate(vehicle.leaseStart)}
            {vehicle.leaseEnd ? ` bis ${formatDate(vehicle.leaseEnd)}` : ""}
            {vehicle.openingDate ? ` · in Haben ab ${formatDate(vehicle.openingDate)}` : ""}
          </p>
          {years.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              Noch kein Jahr gebucht; das geschieht zum Jahresende unter Anlagen.
            </p>
          ) : (
            <ScrollBox label="Gebuchte Jahre des Fahrzeugs">
              <div className="table">
                <div className="table-row head fahrzeug-jahre-cols">
                  <div>Jahr</div>
                  <div className="num">Entnahme</div>
                  <div className="num">Umsatzsteuer</div>
                  <div />
                </div>
                {years.map((row) => (
                  <div key={row.year} className="table-row fahrzeug-jahre-cols">
                    <div className="mono">{row.year}</div>
                    <div className="num">{formatEuro(row.privateUse)}</div>
                    <div className="num">{formatEuro(row.privateUseVat)}</div>
                    <div>
                      <Status tone="ok">Gebucht</Status>
                    </div>
                  </div>
                ))}
              </div>
            </ScrollBox>
          )}
        </section>

        <section className="card stack" aria-labelledby="edit-heading">
          <h2 id="edit-heading">Angaben</h2>
          {booked && (
            <p className="small muted" style={{ margin: 0 }}>
              Es ist schon gebucht; änderbar sind Bezeichnung und Notiz und das Ende, dieses nur in ein Jahr, das noch nicht gebucht ist.
            </p>
          )}
          <LeasedVehicleForm
            key={`angaben-${vehicle.updatedAt.toISOString()}`}
            initial={vehicle}
            locked={booked}
            kleinunternehmer={kleinunternehmer}
            submitLabel="Speichern"
            busy={busy}
            onSubmit={(values) =>
              run(async () => {
                await update({ data: { id: vehicle.id, vehicle: values } });
                await router.invalidate({ sync: true });
              }, "Gespeichert.")
            }
          />
        </section>
      </div>
    </>
  );
}

/** Löschen im Seitenkopf, nur ohne Buchung */
function DeleteVehicle({ vehicle, busy, run }: { vehicle: { id: string; name: string }; busy: boolean; run: ReturnType<typeof useAction>["run"] }) {
  const navigate = useNavigate();
  const remove = useServerFn(deleteLeasedVehicleFn);
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="actions">
      <button type="button" className="btn btn-danger" disabled={busy} onClick={() => setConfirming(true)}>
        Löschen
      </button>
      <ConfirmDialog
        open={confirming}
        title={`${vehicle.name} löschen?`}
        confirmLabel="Fahrzeug löschen"
        danger
        onConfirm={() =>
          run(async () => {
            await remove({ data: vehicle.id });
            await navigate({ to: "/anlagen" });
          })
        }
        onClose={() => setConfirming(false)}
      >
        <p>Das Fahrzeug wird endgültig entfernt. Das lässt sich nicht rückgängig machen.</p>
      </ConfirmDialog>
    </div>
  );
}
