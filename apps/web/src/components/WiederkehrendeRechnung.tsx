import { Link, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type RefObject, useRef, useState } from "react";
import { meldungMitFokus } from "../lib/fokus-woanders.ts";
import { useAction } from "../lib/use-action.ts";
import { useBereichAktiv } from "../lib/use-bereich.ts";
import { dismissDauerbelegZurRechnung } from "../server/functions/dauerbelege.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { Icon } from "./Icon.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";

interface Rechnung {
  id: string;
  supplierName: string;
}

interface VorschlagProps {
  rechnung: Rechnung;
  /** Verschwindet nach „Nicht mehr vorschlagen“ */
  bereich: RefObject<HTMLElement | null>;
  busy: boolean;
  onAblehnen: () => void;
}

function Vorschlag({ rechnung, bereich, busy, onAblehnen }: VorschlagProps) {
  const [frage, setFrage] = useState(false);
  if (!useBereichAktiv("/dauerbelege")) return null;
  return (
    <section ref={bereich} aria-label="Wiederkehrende Rechnung" className="banner banner-info">
      <Icon name="info" />
      <div className="stack" style={{ gap: 8 }}>
        <div>
          <strong>Wiederkehrende Rechnung?</strong>
          <div>
            Sie gilt für ein Jahr. Ein Dauerbeleg legt zum nächsten Termin einen Beleg an und führt den Vertrag unter „Verträge“. Die Rechnung selbst bleibt,
            wie sie ist.
          </div>
        </div>
        <div className="actions">
          <Link to="/dauerbelege/neu" search={{ beleg: rechnung.id }} className="btn btn-sm">
            Als Dauerbeleg anlegen
          </Link>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setFrage(true)}>
            Nicht mehr vorschlagen
          </button>
        </div>
      </div>
      <ConfirmDialog
        open={frage}
        title={`Für „${rechnung.supplierName}“ keinen Dauerbeleg mehr vorschlagen?`}
        confirmLabel="Nicht mehr vorschlagen"
        danger
        onConfirm={onAblehnen}
        onClose={() => setFrage(false)}
      >
        <p>
          Das gilt für alle Rechnungen dieses Lieferanten und lässt sich nicht zurücknehmen. Einen Dauerbeleg kannst du weiterhin im Menü der Rechnung anlegen.
        </p>
      </ConfirmDialog>
    </section>
  );
}

/**
 * Rechnung über ein Jahr ohne Dauerbeleg zum Lieferanten (#4479). Der Hinweis öffnet nur das ausgefüllte Formular. Die Meldung
 * nach „Nicht mehr vorschlagen“ bleibt stehen: Der Knopf, auf dem der Fokus stand, ist dann weg.
 */
export function WiederkehrendeRechnung({ rechnung, vorschlagen }: { rechnung: Rechnung; vorschlagen: boolean }) {
  const router = useRouter();
  const dismiss = useServerFn(dismissDauerbelegZurRechnung);
  const { busy, notice, setNotice, run } = useAction();
  const bereich = useRef<HTMLElement>(null);

  async function ablehnen() {
    // Vor dem Neuladen: danach steht der Vorschlag nicht mehr da
    const weg = bereich.current;
    const gelungen = await run(async () => {
      await dismiss({ data: rechnung.id });
      await router.invalidate();
    });
    if (gelungen) setNotice(meldungMitFokus(`Für „${rechnung.supplierName}“ kommt kein Vorschlag mehr.`, weg));
  }

  return (
    <>
      <NoticeBanner notice={notice} />
      {vorschlagen && <Vorschlag rechnung={rechnung} bereich={bereich} busy={busy} onAblehnen={() => void ablehnen()} />}
    </>
  );
}
