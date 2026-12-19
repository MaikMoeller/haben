import { formatDuration, formatEuro } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { useAction } from "../../lib/use-action.ts";
import { importFastbillTimesFn, previewFastbillTimesFn } from "../../server/functions/fastbill.ts";
import { importMocoTimesFn, previewMocoTimesFn } from "../../server/functions/moco.ts";
import { NoticeBanner } from "../NoticeBanner.tsx";
import { ScrollTable } from "../ScrollTable.tsx";

/* Umzug (Einstellungen › Import) aus FastBill oder MOCO: offene Zeiten als Zeiteinträge (#1522). Erst die Vorschau, übernommen wird erst auf Knopfdruck. */

type Plan = Awaited<ReturnType<typeof previewFastbillTimesFn>>;

const SOURCES = {
  fastbill: {
    name: "FastBill",
    preview: previewFastbillTimesFn,
    take: importFastbillTimesFn,
    intro:
      "Zeiten aus FastBill, die noch auf keiner Rechnung stehen, kommen als Zeiteinträge zum Kunden; abgerechnete stecken schon in den Rechnungen im Archiv. Der Projektname steht als Text am Eintrag, der Satz des Projekts gilt als Stundensatz.",
  },
  moco: {
    name: "MOCO",
    preview: previewMocoTimesFn,
    take: importMocoTimesFn,
    intro:
      "Abrechenbare Zeiten aus MOCO, die noch nicht abgerechnet sind, kommen als Zeiteinträge zum Kunden; abgerechnete stecken schon in den Rechnungen im Archiv. Mitarbeiter und Leistung stehen in der Tätigkeit, der Projektname als Text am Eintrag, der Satz aus MOCO gilt als Stundensatz.",
  },
} as const;

/** importing: Ein Abruf der Belege läuft; bis er fertig ist, holt die Karte keine Zeiten (der Server lehnte ab) */
export function OffeneZeiten({ source, importing = false }: { source: keyof typeof SOURCES; importing?: boolean }) {
  const { name, intro } = SOURCES[source];
  const previewFn = useServerFn(SOURCES[source].preview);
  const importFn = useServerFn(SOURCES[source].take);
  const action = useAction();
  // Danach neu laden: Die Verbindung zeigt die genutzten Anfragen der Stunde
  const router = useRouter();
  const [plan, setPlan] = useState<Plan | null>(null);

  const preview = () =>
    action.run(async () => {
      setPlan(await previewFn());
      await router.invalidate();
    });
  const take = () =>
    action.run(async () => {
      const result = await importFn();
      setPlan(null);
      await router.invalidate();
      const failed = result.failed.length ? `, ${result.failed.length} nicht übernommen` : "";
      action.setNotice({ tone: "ok", text: `${result.created} Zeiteinträge angelegt, ${result.updated} aktualisiert${failed}.` });
    });

  return (
    <section className="card stack" aria-labelledby={`${source}-times-heading`}>
      <h2 id={`${source}-times-heading`} style={{ margin: 0 }}>
        Offene Zeiten
      </h2>
      <p className="muted small" style={{ margin: 0 }}>
        {intro} Ein zweites Übernehmen aktualisiert statt zu verdoppeln.
      </p>
      <NoticeBanner notice={action.notice} />
      {importing && (
        <p className="small" role="status" style={{ margin: 0 }}>
          Die Zeiten lassen sich holen, sobald der Abruf aus {name} fertig ist.
        </p>
      )}
      {!importing && action.busy && (
        <p className="small" role="status" style={{ margin: 0 }}>
          Holt Projekte und Zeiten aus {name}, je 100 eine Anfrage. Das kann eine Minute dauern.
        </p>
      )}
      {plan && <TimesPlan plan={plan} name={name} />}
      <div className="actions">
        <button type="button" className="btn" disabled={action.busy || importing} onClick={preview}>
          {plan ? "Vorschau neu holen" : "Vorschau holen"}
        </button>
        {plan && plan.ready > 0 && (
          <button type="button" className="btn btn-primary" disabled={action.busy || importing} onClick={take}>
            {plan.ready} {plan.ready === 1 ? "Zeiteintrag" : "Zeiteinträge"} übernehmen
          </button>
        )}
      </div>
    </section>
  );
}

function TimesPlan({ plan, name }: { plan: Plan; name: string }) {
  const billed =
    plan.billed === null
      ? `${plan.billedInHaben} in Haben abgerechnet und nicht übernommen.`
      : `${plan.billed} in ${name} abgerechnet und ${plan.billedInHaben} in Haben abgerechnet, beide nicht übernommen.`;
  const archived = plan.archived ? ` ${plan.archived} aus archivierten Projekten bleiben draußen.` : "";
  return (
    <>
      <p className="small" role="status" style={{ margin: 0 }}>
        {plan.ready} offen und übernehmbar, {plan.problems.length} mit Fehlern, {billed}
        {archived}
      </p>
      {plan.customers.length > 0 && (
        <ScrollTable className="report-table">
          <thead>
            <tr>
              <th scope="col">Kunde</th>
              <th scope="col" className="num">
                Einträge
              </th>
              <th scope="col" className="num">
                Dauer
              </th>
              <th scope="col" className="num">
                Summe netto
              </th>
            </tr>
          </thead>
          <tbody>
            {plan.customers.map((c) => (
              <tr key={c.name}>
                <td>{c.name}</td>
                <td className="num">{c.entries}</td>
                <td className="num">{formatDuration(c.minutes)} Std.</td>
                <td className="num">{formatEuro(c.amountCents)}</td>
              </tr>
            ))}
          </tbody>
        </ScrollTable>
      )}
      {plan.problems.length > 0 && (
        <ul className="small" style={{ margin: 0, paddingLeft: 20 }}>
          {plan.problems.map((p) => (
            <li key={p.timeId}>
              {p.customer}, Zeit {p.timeId}: {p.reason}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
