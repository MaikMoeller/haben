import { Link, createFileRoute } from "@tanstack/react-router";
import { HilfeTipp } from "../../components/EinklappKarte.tsx";
import { formatMonthLabel } from "../../lib/month-picker.ts";
import { menueGruppe } from "../../lib/menue-gruppe.ts";
import { tabTitel } from "../../lib/tab-titel.ts";
import { getFristen } from "../../server/functions/fristen.ts";
import styles from "../../styles/auswertungen.css?url";
import { ErledigteFristen, OffeneFristen } from "./-fristen-tabelle.tsx";
import { KalenderAboDialog, KalenderAboHinweis, KalenderAboKnopf, useKalenderAbo } from "./-kalender-abo.tsx";

export const Route = createFileRoute("/_app/fristen")({
  loader: () => getFristen(),
  head: () => ({ meta: [{ title: tabTitel("Fristen") }], links: [{ rel: "stylesheet", href: styles }] }),
  component: FristenPage,
});

function FristenPage() {
  const { today, fristen, abo, aboStatus, beginn } = Route.useLoaderData();
  const kalender = useKalenderAbo({ abo, aboStatus });
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">{menueGruppe("/fristen")}</div>
          <div className="fristen-kopf">
            <h1>Fristen</h1>
            <FristenHilfe />
          </div>
        </div>
        <KalenderAboKnopf kalender={kalender} />
      </div>
      <div className="stack" style={{ gap: 12 }}>
        <KalenderAboHinweis kalender={kalender} />
        <FristenBeginn {...beginn} />
        <OffeneFristen fristen={fristen} today={today} />
        <ErledigteFristen fristen={fristen} today={today} />
      </div>
      <KalenderAboDialog kalender={kalender} />
    </>
  );
}

/** Eingestellter Beginn aus den Firmendaten (#3662), damit eine falsche Angabe nicht unbemerkt Fristen verdeckt */
export function FristenBeginn({ ersteVoranmeldung, ersteJahreserklaerung }: { ersteVoranmeldung: string | null; ersteJahreserklaerung: number | null }) {
  const teile = [
    ...(ersteVoranmeldung ? [`Voranmeldungen ab ${formatMonthLabel(ersteVoranmeldung)}`] : []),
    ...(ersteJahreserklaerung ? [`Jahreserklärungen ab ${ersteJahreserklaerung}`] : []),
  ];
  if (teile.length === 0) return null;
  return (
    <p className="small muted" style={{ margin: 0 }}>
      {teile.join(", ")}, frühere stehen hier nicht.{" "}
      <Link to="/einstellungen" search={{ bereich: "firma" }} hash="company-erste-meldungen">
        Beginn ändern
      </Link>
    </p>
  );
}

/** Toggletip statt `Erklaerung`, weil der Text Links enthält */
function FristenHilfe() {
  return (
    <HilfeTipp name="Welche Fristen hier stehen">
      <ul>
        <li>Umsatzsteuer-Voranmeldungen (UStVA), Jahreserklärungen und Vorauszahlungen</li>
        <li>
          Einspruchsfristen aus dem <Link to="/finanzamt">ELSTER-Postfach</Link> und der Ablauf des Zertifikats
        </li>
        <li>
          Beitragsnachweise und Meldungen im <Link to="/sv-meldeportal">SV-Meldeportal</Link>
        </li>
      </ul>
      <p className="muted">
        Fällt eine Steuerfrist auf ein Wochenende oder einen Feiertag, gilt der nächste Werktag. Erledigt ist, was echt übermittelt oder als im Portal abgegeben
        vermerkt ist.
      </p>
    </HilfeTipp>
  );
}
