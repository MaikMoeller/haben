import { formatEuro, gewinnanteile, SPHAEREN } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog.tsx";
import { Field } from "../../components/Field.tsx";
import { NoticeBanner } from "../../components/NoticeBanner.tsx";
import { anteilText, parseAnteil } from "../../lib/anteil.ts";
import { formatDate } from "../../lib/format.ts";
import { useAction } from "../../lib/use-action.ts";
import { bucheUmlageFn } from "../../server/functions/journal.ts";
import type { getSphaerenBericht } from "../../server/functions/reports.ts";

type Auswahl = NonNullable<NonNullable<Awaited<ReturnType<typeof getSphaerenBericht>>>["umlage"]>;

function vorschau(kosten: Auswahl["kosten"], ziele: (Auswahl["ziele"][number] & { punkte: number })[]) {
  // Je Ausgangszeile runden, genau wie im Journal. Erst danach die Zielbeträge addieren.
  const teile = kosten.map((k) =>
    gewinnanteile(
      k.betrag,
      ziele.map((z) => z.punkte),
    ),
  );
  const gruppen = new Map<string, number>();
  for (const [i, z] of ziele.entries()) {
    const name = SPHAEREN[z.sphaere];
    gruppen.set(name, (gruppen.get(name) ?? 0) + teile.reduce((s, t) => s + t[i]!, 0));
  }
  return [
    { label: "Entlastung Sammelposten", value: formatEuro(kosten.reduce((s, k) => s + k.betrag, 0)), strong: true },
    ...Array.from(gruppen, ([label, betrag]) => ({ label, value: formatEuro(betrag) })),
  ];
}

export function SphaerenUmlage({ daten }: { daten: Auswahl }) {
  const router = useRouter();
  const buchen = useServerFn(bucheUmlageFn);
  const { run, busy, notice } = useAction();
  const [ids, setIds] = useState<string[]>([]);
  const [werte, setWerte] = useState(new Map<string, string>());
  const [offen, setOffen] = useState(false);
  const kosten = daten.kosten.filter((k) => ids.includes(k.id));
  const ziele = daten.ziele.flatMap((z) => {
    const wert = werte.get(z.code)?.trim();
    return wert ? [{ ...z, punkte: parseAnteil(wert) ?? 0 }] : [];
  });
  const summe = ziele.reduce((s, z) => s + z.punkte, 0);
  const gueltig = kosten.length > 0 && kosten.length === ids.length && summe === 10000 && ziele.every((z) => z.punkte > 0);
  async function bestaetigen() {
    if (!gueltig || busy) return;
    await run(async () => {
      await buchen({ data: { ids, datum: daten.datum, ziele: ziele.map(({ code, punkte }) => ({ code, punkte })) } });
      setIds([]);
      setWerte(new Map());
      await router.invalidate();
    }, "Umlage gebucht. Du kannst sie im Journal stornieren.");
  }
  if (!daten.kosten.length) return <NoticeBanner notice={notice} />;
  return (
    <section className="card stack" aria-labelledby="umlage-titel">
      <h2 id="umlage-titel">Kosten umlegen</h2>
      <NoticeBanner notice={notice} />
      <p>Wähle die Kosten auf dieser Seite aus, für die derselbe Schlüssel gilt.</p>
      {daten.kosten.map((k) => (
        <label key={k.id} className="checkbox">
          <input
            type="checkbox"
            disabled={busy}
            checked={ids.includes(k.id)}
            onChange={(e) => setIds(e.target.checked ? [...ids, k.id] : ids.filter((id) => id !== k.id))}
          />
          <span>
            {formatDate(k.tag)} · {k.text} · Konto {k.konto}
            {k.kost2 && ` · KOST2 ${k.kost2}`} · <strong>{formatEuro(k.betrag)}</strong>
          </span>
        </label>
      ))}
      {kosten.length > 0 && (
        <>
          <div className="form-grid">
            {daten.ziele.map((z) => (
              <Field
                key={z.code}
                label={`${z.code} · ${z.name} (%)`}
                hint={SPHAEREN[z.sphaere]}
                error={werte.get(z.code)?.trim() && !parseAnteil(werte.get(z.code)!) ? "Gib mehr als 0 und höchstens 100 % ein oder lass das Feld leer." : null}
              >
                {(feld) => (
                  <input
                    {...feld}
                    inputMode="decimal"
                    disabled={busy}
                    value={werte.get(z.code) ?? ""}
                    onChange={(e) => setWerte(new Map(werte).set(z.code, e.target.value))}
                  />
                )}
              </Field>
            ))}
          </div>
          <p role="status">
            {daten.ziele.length
              ? `Verteilt: ${anteilText(summe)} von 100 %. Lass nicht benötigte Felder leer.`
              : "Lege zuerst eine KOST1-Kostenstelle mit einer Zielsphäre an."}
          </p>
          <div className="actions">
            <button type="button" className="btn btn-primary" disabled={busy || !gueltig} onClick={() => setOffen(true)}>
              Umlage prüfen
            </button>
          </div>
        </>
      )}
      {gueltig && (
        <ConfirmDialog
          open={offen}
          onClose={() => setOffen(false)}
          onConfirm={() => void bestaetigen()}
          title="Kosten umlegen?"
          confirmLabel="Umlage buchen"
          facts={vorschau(kosten, ziele)}
        >
          <p>Haben bucht am {formatDate(daten.datum)} für jede ausgewählte Zeile eine eigene Umbuchung. Sachkonto und KOST2 bleiben erhalten.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
