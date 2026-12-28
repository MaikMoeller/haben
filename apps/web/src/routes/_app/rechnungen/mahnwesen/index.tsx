import { tabTitel } from "../../../../lib/tab-titel.ts";
import { Link, createFileRoute, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { belegartWorte } from "@haben/core";
import { ErinnerungenHinweis } from "../../../../components/ErinnerungenTeile.tsx";
import { InvoiceTabs } from "../../../../components/InvoiceTabs.tsx";
import { NoticeBanner } from "../../../../components/NoticeBanner.tsx";
import { useAction } from "../../../../lib/use-action.ts";
import { MahnsperreDialog } from "../../../../components/MahnsperreDialog.tsx";
import { useBereichAktiv } from "../../../../lib/use-bereich.ts";
import { getOverdue, liftDunningHoldFn } from "../../../../server/functions/dunning.ts";
import { getErinnerungenAnzahl } from "../../../../server/functions/zahlungserinnerung.ts";
import { AusgenommenListe, MahnListe, type OverdueItem } from "./-mahnwesen-liste.tsx";

export const Route = createFileRoute("/_app/rechnungen/mahnwesen/")({
  loader: async () => {
    const [overdue, erinnerungen] = await Promise.all([getOverdue(), getErinnerungenAnzahl()]);
    return { ...overdue, erinnerungen };
  },
  head: () => ({ meta: [{ title: tabTitel("Mahnwesen") }] }),
  component: DunningPage,
});

function DunningPage() {
  const { items, today, erinnerungen } = Route.useLoaderData();
  const mahnwesen = useBereichAktiv("mahnwesen");
  const [holding, setHolding] = useState<OverdueItem | null>(null);
  const offen = items.filter((invoice) => !invoice.hold);
  const ausgenommen = items.filter((invoice) => invoice.hold);
  const router = useRouter();
  const lift = useServerFn(liftDunningHoldFn);
  // Ausnehmen und Aufheben nehmen die Zeile samt Auslöser mit: Die Meldung steht über beiden Listen und bekommt den Fokus
  const { busy, notice, setNotice, run } = useAction();
  const melden = (text: string) => setNotice({ tone: "ok", text, fokus: true });

  async function aufheben(invoice: OverdueItem) {
    const ok = await run(async () => {
      await lift({ data: invoice.id });
      await router.invalidate();
    });
    if (ok) melden(`${belegartWorte(invoice.documentType).wort} ${invoice.number} lässt sich wieder mahnen.`);
  }
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link to="/rechnungen">Rechnungen</Link> › Mahnwesen
          </div>
          <h1>Mahnwesen</h1>
        </div>
      </div>
      <InvoiceTabs />
      {mahnwesen && <ErinnerungenHinweis anzahl={erinnerungen} />}
      <NoticeBanner notice={notice} />
      <section className="card" aria-label="Überfällige Rechnungen">
        {offen.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            {ausgenommen.length > 0
              ? "Keine weiteren überfälligen Rechnungen zum Mahnen."
              : "Keine überfälligen Rechnungen. Ob eine Rechnung bezahlt ist, ergibt sich aus den Zuordnungen im Bankabgleich."}
          </p>
        ) : (
          <MahnListe items={offen} today={today} mahnwesen={mahnwesen} onHold={setHolding} />
        )}
      </section>
      {ausgenommen.length > 0 && (
        <AusgenommenListe items={ausgenommen} today={today} mahnwesen={mahnwesen} busy={busy} onLift={(invoice) => void aufheben(invoice)} />
      )}
      {holding && <MahnsperreDialog invoice={holding} onClose={() => setHolding(null)} onDone={melden} />}
      <p className="small muted">
        Mahngebühr, Frist und Basiszinssatz stellst du in den{" "}
        <Link to="/einstellungen" search={{ bereich: "firma" }} hash="company-dunning">
          Einstellungen
        </Link>{" "}
        ein.
        {mahnwesen && (
          <>
            {" "}
            Für Kunden, bei denen das eingeschaltet ist, bereitet Haben <Link to="/rechnungen/mahnwesen/freigeben">Zahlungserinnerungen zur Freigabe</Link> vor.
          </>
        )}
      </p>
    </>
  );
}
