import { tabTitel } from "../../../lib/tab-titel.ts";
import {
  ASSET_KINDS,
  ASSET_METHODS,
  formatDecimal,
  formatEuro,
  parseEuro,
  formatDegressiveRate,
  elektroAvailable,
  nutztHandelsplan,
  isKapitalgesellschaft,
  wirtschaftsjahrNummer,
  type SpecialDepreciationAmount,
} from "@haben/core";
import { Link, createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, useState } from "react";
import { useFokusNachSperre } from "../../../lib/use-fokus-nach-sperre.ts";
import { Field } from "../../../components/Field.tsx";
import { AssetForm, type AssetFormValues } from "../../../components/AssetForm.tsx";
import { formatDate } from "../../../lib/format.ts";
import { NoticeBanner } from "../../../components/NoticeBanner.tsx";
import { useSubmitCheck } from "../../../lib/use-submit-check.ts";
import { useAction } from "../../../lib/use-action.ts";
import { deleteAssetFn, getAssetDetail, updateAssetFn } from "../../../server/functions/assets.ts";
import { getCostCenters } from "../../../server/functions/kostenstellen.ts";
import { ConfirmDialog } from "../../../components/ConfirmDialog.tsx";
import { ScrollBox } from "../../../components/ScrollTable.tsx";
import { Status } from "../../../components/Status.tsx";

export const Route = createFileRoute("/_app/anlagen/$id")({
  loader: async ({ params }) => {
    const [detail, centers] = await Promise.all([getAssetDetail({ data: params.id }), getCostCenters()]);
    return { ...detail, costCenters: centers };
  },
  head: ({ loaderData }) => ({ meta: [{ title: tabTitel(loaderData?.asset.name ?? "Anlage") }] }),
  component: AssetPage,
});

function AssetPage() {
  const { asset, bookedYears, privateUseDate, documentInputVat, kleinunternehmer, costCenters } = Route.useLoaderData();
  const { rechtsform, wirtschaftsjahrBeginn } = Route.useRouteContext();
  const wjahr = (date: string) => wirtschaftsjahrNummer(date, wirtschaftsjahrBeginn);
  const router = useRouter();
  const update = useServerFn(updateAssetFn);
  const { busy, notice, run } = useAction();
  const initial = assetValues(asset);
  const firstYear = wjahr(asset.acquisitionDate);
  // Neue Angaben, auch aus einem anderen Tab, stehen in initial. Nach dem eigenen Speichern
  // setzt der Zähler das Formular auch dann zurück, wenn etwa nur Leerzeichen wegfallen.
  const [formVersion, setFormVersion] = useState(0);

  const booked = bookedYears.length > 0 || asset.openingEntryId !== null;
  const fromDocument = asset.documentId !== null;
  // Belege legen die Grundlagen fest, auch über nachträgliche Anschaffungskosten einer übernommenen Anlage (#3938)
  const withDocument = fromDocument || asset.additions.length > 0;
  const lastBooked = bookedYears.at(-1) ?? null;
  // § 7 Abs. 3 EStG: Wechsel zur linearen AfA, solange er noch nicht gebucht ist
  const switchEditable = asset.method === "degressiv" && (lastBooked === null || asset.linearFromYear === null || asset.linearFromYear > lastBooked);
  // Abgang und Entnahme nur in ein Jahr ohne gebuchte AfA
  const disposalLocked = asset.disposalDate !== null && lastBooked !== null && wjahr(asset.disposalDate) <= lastBooked;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link to="/anlagen">Anlagen</Link> › {ASSET_KINDS[asset.kind].label}
          </div>
          <h1>{asset.name}</h1>
        </div>
        {!booked && !withDocument && <DeleteAsset asset={asset} busy={busy} run={run} />}
      </div>
      <NoticeBanner notice={notice} />

      <div className="grid-main">
        <DepreciationPlan />
        <section className="card stack" aria-labelledby="edit-heading">
          <h2 id="edit-heading">Angaben</h2>
          {(booked || withDocument) && (
            <p className="small muted" style={{ margin: 0 }}>
              {booked
                ? "Es ist schon gebucht; änderbar sind Bezeichnung und Notiz sowie für ungebuchte Jahre Abgang samt Entnahme, Sonder-AfA und der Wechsel von degressiver zu linearer AfA."
                : !fromDocument
                  ? "Mit nachträglichen Anschaffungskosten aus einem gebuchten Beleg stehen Art, Datum und Kosten fest; bis zur ersten AfA lassen sich Abschreibung und Nutzungsdauer ändern."
                  : "Art, Datum und Kosten kommen aus dem gebuchten Beleg; bis zur ersten AfA lassen sich Abschreibung und Nutzungsdauer ändern."}
            </p>
          )}
          {(asset.method === "linear" || asset.method === "degressiv") && (
            <SpecialDepreciationForm
              key={`${asset.id}-${firstYear}-${lastBooked}`}
              firstYear={firstYear}
              specialDepreciation={asset.specialDepreciation}
              lastBooked={lastBooked}
              nurSteuerlich={nutztHandelsplan(rechtsform)}
              busy={busy}
              onSave={(specialDepreciation) =>
                run(async () => {
                  await update({ data: { id: asset.id, asset: { name: asset.name, specialDepreciation } } });
                  await router.invalidate({ sync: true });
                }, "Sonder-AfA gespeichert.")
              }
            />
          )}
          <AssetForm
            key={JSON.stringify([asset.id, initial, privateUseDate, formVersion])}
            initial={initial}
            sperren={{
              locked: booked || withDocument,
              privateUseLocked: booked,
              disposalLocked,
              lifeEditable: !booked,
              switchEditable,
              costCenterLocked: booked,
            }}
            privateUseAvailable={!isKapitalgesellschaft(rechtsform)}
            elektroOffered={elektroAvailable(rechtsform)}
            kleinunternehmer={kleinunternehmer}
            privateUseDate={privateUseDate}
            inputVatDefault={documentInputVat ?? false}
            showOpening={!fromDocument}
            costCenters={costCenters}
            submitLabel="Speichern"
            busy={busy}
            onSubmit={(values) =>
              run(async () => {
                const { openingDate, openingBookValue, ...rest } = values;
                await update({
                  data: { id: asset.id, asset: withDocument ? rest : { ...rest, openingDate, openingBookValue } },
                });
                await router.invalidate({ sync: true });
                setFormVersion((version) => version + 1);
              }, "Gespeichert.")
            }
          />
        </section>
      </div>
    </>
  );
}

function assetValues(asset: Awaited<ReturnType<typeof getAssetDetail>>["asset"]): AssetFormValues {
  return {
    name: asset.name,
    kind: asset.kind,
    method: asset.method,
    acquisitionDate: asset.acquisitionDate,
    cost: asset.cost,
    usefulLifeMonths: asset.usefulLifeMonths,
    degressiveRate: asset.degressiveRate,
    linearFromYear: asset.linearFromYear,
    memoValue: asset.memoValue,
    openingDate: asset.openingDate ?? "",
    openingBookValue: asset.openingBookValue ?? 0,
    kost1Id: asset.kost1Id,
    kost2Id: asset.kost2Id,
    disposalDate: asset.disposalDate,
    disposalWithdrawal: asset.disposalWithdrawal,
    privateUse: asset.privateUse,
    note: asset.note,
  };
}

function DepreciationPlan() {
  const { asset, schedule, bookedYears } = Route.useLoaderData();
  return (
    <section className="card stack" aria-labelledby="plan-heading">
      <h2 id="plan-heading">Abschreibungsplan</h2>
      <p className="small muted" style={{ margin: 0 }}>
        {ASSET_METHODS[asset.method]}
        {asset.usefulLifeMonths ? `, ${asset.usefulLifeMonths / 12} Jahre` : ""}
        {asset.degressiveRate ? `, ${formatDegressiveRate(asset.degressiveRate)}` : ""}
        {asset.linearFromYear ? `, linear ab ${asset.linearFromYear}` : ""}
        {asset.memoValue ? ", Erinnerungswert 1 €" : ""} · Konto {asset.account} ·{" "}
        {asset.documentId ? (
          <Link to="/belege/$id" params={{ id: asset.documentId }}>
            Anschaffungsbeleg
          </Link>
        ) : (
          `in Haben seit dem ${formatDate(asset.openingDate!)}`
        )}
      </p>
      {asset.additions.length > 0 && (
        <div className="small">
          Anschaffungskosten zusammen {formatEuro(asset.additions.reduce((s, a) => s + a.amount, asset.cost))}, davon nachträglich:
          <ul style={{ margin: 0, paddingLeft: 20 }}>
            {asset.additions.map((a) => (
              <li key={`${a.documentId}-${a.documentAssetNumber}`}>
                {formatEuro(a.amount)},{" "}
                <Link to="/belege/$id" params={{ id: a.documentId }}>
                  Beleg vom {formatDate(a.date)}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      <ScrollBox label="Jahresbeträge der Anlage">
        <div className="table">
          <div className="table-row head plan-cols">
            <div>Jahr (€)</div>
            <div className="num">Buchwert Anfang</div>
            <div className="num">Zugang</div>
            <div className="num">AfA</div>
            <div className="num">Abgang</div>
            <div className="num">Buchwert Ende</div>
            <div />
          </div>
          {schedule.map((row) => (
            <div key={row.year} className="table-row plan-cols">
              <div className="mono">{row.year}</div>
              <div className="num">{formatDecimal(row.opening)}</div>
              <div className="num">{formatDecimal(row.addition)}</div>
              <div className="num">
                {formatDecimal(row.depreciation)}
                {row.specialDepreciation ? <div className="small">+ {formatDecimal(row.specialDepreciation)} Sonder-AfA</div> : null}
              </div>
              <div className="num">{formatDecimal(row.disposal)}</div>
              <div className="num">{formatDecimal(row.closing)}</div>
              <div>{bookedYears.includes(row.year) ? <Status tone="ok">Gebucht</Status> : null}</div>
            </div>
          ))}
        </div>
      </ScrollBox>
    </section>
  );
}

/** Löschen im Seitenkopf, nur für übernommene Anlagen ohne Buchung */
function DeleteAsset({ asset, busy, run }: { asset: { id: string; name: string }; busy: boolean; run: ReturnType<typeof useAction>["run"] }) {
  const navigate = useNavigate();
  const remove = useServerFn(deleteAssetFn);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  return (
    <div className="actions">
      <button type="button" className="btn btn-danger" disabled={busy} onClick={() => setConfirmingDelete(true)}>
        Löschen
      </button>
      <ConfirmDialog
        open={confirmingDelete}
        title={`${asset.name} löschen?`}
        confirmLabel="Anlage löschen"
        danger
        onConfirm={() =>
          run(async () => {
            await remove({ data: asset.id });
            await navigate({ to: "/anlagen" });
          })
        }
        onClose={() => setConfirmingDelete(false)}
      >
        <p>Die Anlage wird endgültig entfernt. Das lässt sich nicht rückgängig machen.</p>
      </ConfirmDialog>
    </div>
  );
}

/**
 * Sonder-AfA nach § 7g EStG für das Anschaffungsjahr und die vier Folgejahre, gebuchte Jahre gesperrt. Ein eigenes
 * Formular mit eigenem Knopf, weil es auch neben einem gesperrten Anlagenformular speichert; auf der Seite aber der
 * erste Abschnitt der Karte „Angaben“, bündig mit denen des Anlagenformulars darunter. Die Linie zu „Anlage“ zieht
 * styles.css (`.plain-sections + form`).
 */
function SpecialDepreciationForm({
  firstYear,
  specialDepreciation,
  lastBooked,
  nurSteuerlich,
  busy,
  onSave,
}: {
  firstYear: number;
  specialDepreciation: SpecialDepreciationAmount[];
  lastBooked: number | null;
  nurSteuerlich: boolean;
  busy: boolean;
  onSave: (entries: SpecialDepreciationAmount[]) => Promise<boolean>;
}) {
  // Nur Eingaben überlagern die gespeicherten Beträge. Die Felder bleiben für die Fokusrückgabe bestehen.
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [confirmed, setConfirmed] = useState(false);
  useFokusNachSperre(busy);
  const amounts = Array.from({ length: 5 }, (_, index) => {
    const year = firstYear + index;
    const saved = specialDepreciation.find((entry) => entry.year === year)?.amount ?? 0;
    const locked = year <= (lastBooked ?? 0);
    const value = edits[year] ?? formatDecimal(saved);
    return { year, value, locked, amount: locked ? saved : parseEuro(value || "0") };
  });
  const needsConfirmation = amounts.some(({ locked, amount }) => !locked && (amount ?? 0) > 0);
  const errors = Object.fromEntries(
    amounts.map(({ year, amount }) => [String(year), amount === null || amount < 0 ? "Trag einen Betrag ab 0 € in vollen Cent ein." : null]),
  );
  const { form, error, check } = useSubmitCheck<string>({
    ...errors,
    confirmed: needsConfirmation && !confirmed ? "Bestätige die Voraussetzungen für die Sonder-AfA." : null,
  });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!check()) return;
    const entries = amounts.flatMap(({ year, amount }) => (amount && amount > 0 ? [{ year, amount }] : []));
    if (await onSave(entries)) {
      setEdits({});
      setConfirmed(false);
    }
  }

  return (
    <form ref={form} noValidate className="plain-sections" onSubmit={submit}>
      <section className="form-section" aria-labelledby="asset-special-depreciation">
        <h3 id="asset-special-depreciation">Sonder-AfA nach § 7g EStG</h3>
        {nurSteuerlich && <p>Die Sonder-AfA wirkt sich nur steuerlich aus. Der Abschreibungsplan oben zeigt die handelsrechtlichen Werte.</p>}
        <fieldset className="stack fieldset-plain" disabled={busy}>
          {amounts.map(({ year, locked, value }) => (
            <Field key={year} label={`${year} (€)`} error={error(String(year))}>
              {(control) => (
                <input
                  {...control}
                  inputMode="decimal"
                  value={value}
                  disabled={locked}
                  onChange={(event) => setEdits({ ...edits, [year]: event.target.value })}
                />
              )}
            </Field>
          ))}
          <label className="checkbox">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
              aria-required={needsConfirmation}
              aria-invalid={Boolean(error("confirmed"))}
              aria-describedby={error("confirmed") ? "sonder-afa-bestaetigung-fehler" : undefined}
            />{" "}
            Der maßgebliche Vorjahresgewinn beträgt höchstens 200.000 €. Die Anlage wird im Anschaffungsjahr und im Folgejahr vermietet oder zu mindestens 90 %
            in einer inländischen Betriebsstätte betrieblich genutzt.
          </label>
          {error("confirmed") && (
            <p id="sonder-afa-bestaetigung-fehler" className="field-error">
              {error("confirmed")}
            </p>
          )}
          <div className="actions">
            <button type="submit" className="btn">
              Sonder-AfA speichern
            </button>
          </div>
        </fieldset>
      </section>
    </form>
  );
}
