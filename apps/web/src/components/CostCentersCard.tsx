import { SPHAEREN_AUSWAHL, SPHAEREN_ZUORDNUNGEN, type SphaerenZuordnung, sphaerenKennungenText, sphaerenKennungProblem } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import { useAction } from "../lib/use-action.ts";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import { archiveCostCenterFn, createCostCenterFn, type getBetriebe, type getCostCenters, renameCostCenterFn } from "../server/functions/kostenstellen.ts";
import { Field } from "./Field.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { Select } from "./Select.tsx";
import { SphaerenSchalter } from "./SphaerenSchalter.tsx";

type CostCenter = Awaited<ReturnType<typeof getCostCenters>>[number];
type Betrieb = Awaited<ReturnType<typeof getBetriebe>>[number];
type Action = Pick<ReturnType<typeof useAction>, "busy" | "run">;
const nameError = (name: string) => (!name.trim() ? "Gib einen Namen ein." : null);

/**
 * Kostenstellen für KOST1 und KOST2. Eine GmbH oder UG kann Sphären einschalten (#497); dann trägt eine neue
 * KOST1-Kostenstelle auf Wunsch ihre Sphäre, fest wie Kennung und Feld. Ein Einzelunternehmen mit eingeschalteten Betrieben
 * (#484) wählt stattdessen den Betrieb der KOST1: Pflicht und ebenfalls fest.
 */
export function CostCentersCard({
  costCenters,
  gesellschaft = false,
  sphaeren = false,
  betriebe = [],
  betriebeAktiv = false,
}: {
  costCenters: CostCenter[];
  gesellschaft?: boolean;
  sphaeren?: boolean;
  /** Betriebe der Firma (#484); wirken nur mit `betriebeAktiv` */
  betriebe?: Betrieb[];
  betriebeAktiv?: boolean;
}) {
  const { busy, notice, run } = useAction();
  return (
    <section className="card stack" aria-labelledby="cost-centers-heading">
      <h2 id="cost-centers-heading" style={{ margin: 0 }}>
        Kostenstellen
      </h2>
      <p className="muted small" style={{ margin: 0 }}>
        Lege Kostenstellen getrennt für die DATEV-Felder KOST1 und KOST2 an. Das gewählte Feld
        {gesellschaft && sphaeren
          ? ", die Kennung und die Sphäre bleiben"
          : betriebeAktiv
            ? ", die Kennung und der Betrieb bleiben"
            : " und die Kennung bleiben"}{" "}
        nach dem Anlegen fest.
      </p>
      {gesellschaft && <SphaerenSchalter sphaeren={sphaeren} />}
      <NoticeBanner notice={notice} />
      <NewCostCenterForm busy={busy} run={run} sphaeren={gesellschaft && sphaeren} betriebe={betriebeAktiv ? betriebe : null} />
      {costCenters.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          Noch keine Kostenstellen.
        </p>
      ) : (
        <div role="group" aria-label="Kostenstellen der Firma">
          {costCenters.map((center) => (
            <CostCenterRow
              key={center.id}
              center={center}
              mitSphaeren={gesellschaft && sphaeren}
              betriebe={betriebeAktiv ? betriebe : null}
              busy={busy}
              run={run}
            />
          ))}
        </div>
      )}
    </section>
  );
}

const sphaereLesen = (value: string): SphaerenZuordnung | null => SPHAEREN_AUSWAHL.find((key) => key === value) ?? null;

function kennungHinweis(sphaere: SphaerenZuordnung | null, mitSphaeren: boolean): string {
  if (sphaere) {
    const standard = sphaerenKennungenText(sphaere);
    return `Üblich ist ${standard}. Schon vergeben? Stimme eine freie Kennung mit der Kanzlei ab.`;
  }
  return mitSphaeren ? "Bis zu 36 Zeichen. Wähle den Sammelposten ausdrücklich aus." : "Bis zu 36 Zeichen, etwa KFZ_A.";
}

function NewCostCenterForm({ busy, run, sphaeren, betriebe }: Action & { sphaeren: boolean; betriebe: Betrieb[] | null }) {
  const create = useServerFn(createCostCenterFn);
  const router = useRouter();
  const [dimension, setDimension] = useState<CostCenter["dimension"]>("kost1");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [gewaehlt, setSphaere] = useState<SphaerenZuordnung | null>(null);
  // Eine Sphäre gibt es nur an KOST1 und nur, wenn die Firma Sphären erfasst
  const mitSphaere = sphaeren && dimension === "kost1";
  const sphaere = mitSphaere ? gewaehlt : null;
  // Einen Betrieb gibt es nur an KOST1 und nur, wenn die Firma Betriebe erfasst; der Betrieb wird gewählt, nicht vorgewählt
  const mitBetrieb = betriebe !== null && dimension === "kost1";
  const [betriebWahl, setBetriebWahl] = useState<string | null>(null);
  const betriebId = mitBetrieb ? betriebWahl : null;
  const { form, check, error } = useSubmitCheck({
    code: /^[A-Za-z0-9_][A-Za-z0-9_ ]{0,35}$/.test(code.trim())
      ? sphaerenKennungProblem(code.trim(), sphaere)
      : "Gib eine Kennung mit Buchstaben, Ziffern, Unterstrichen oder Leerzeichen ein.",
    name: nameError(name),
    betrieb: mitBetrieb && !betriebId ? "Wähle den Betrieb." : null,
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!check()) return;
    void run(async () => {
      await create({ data: { dimension, code, name, sphaere, betriebId } });
      setCode("");
      setName("");
      setSphaere(null);
      setBetriebWahl(null);
      await router.invalidate();
    }, `Kostenstelle „${code.trim()}“ angelegt.`);
  }

  return (
    <form ref={form} onSubmit={submit} className="stack" aria-label="Neue Kostenstelle" noValidate>
      <div className={`form-row ${mitSphaere || mitBetrieb ? "cols-2" : "cols-3"}`}>
        <Field label="DATEV-Feld">
          {(control) => (
            <Select
              {...control}
              value={dimension}
              onChange={(value) => setDimension(value === "kost2" ? "kost2" : "kost1")}
              options={[
                { value: "kost1", label: "KOST1" },
                { value: "kost2", label: "KOST2" },
              ]}
              disabled={busy}
            />
          )}
        </Field>
        {mitSphaere && (
          <Field label="Sphäre">
            {(control) => (
              <Select
                {...control}
                value={sphaere ?? ""}
                onChange={(value) => setSphaere(sphaereLesen(value))}
                options={[{ value: "", label: "Keine Sphäre" }, ...SPHAEREN_AUSWAHL.map((key) => ({ value: key, label: SPHAEREN_ZUORDNUNGEN[key] }))]}
                disabled={busy}
              />
            )}
          </Field>
        )}
        {mitBetrieb && (
          <Field label="Betrieb" error={error("betrieb")}>
            {(control) => (
              <Select
                {...control}
                value={betriebId ?? ""}
                onChange={(value) => setBetriebWahl(value || null)}
                options={[{ value: "", label: "Bitte wählen" }, ...betriebe.map((b) => ({ value: b.id, label: b.name }))]}
                disabled={busy}
              />
            )}
          </Field>
        )}
        <Field label="Kennung" hint={kennungHinweis(sphaere, mitSphaere)} error={error("code")}>
          {(control) => <input {...control} className="mono" value={code} maxLength={36} onChange={(e) => setCode(e.target.value)} required />}
        </Field>
        <Field label="Name" error={error("name")}>
          {(control) => <input {...control} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} required />}
        </Field>
      </div>
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          Kostenstelle anlegen
        </button>
      </div>
    </form>
  );
}

function CostCenterRow({ center, busy, run, mitSphaeren, betriebe }: { center: CostCenter; mitSphaeren: boolean; betriebe: Betrieb[] | null } & Action) {
  const router = useRouter();
  const rename = useServerFn(renameCostCenterFn);
  const archive = useServerFn(archiveCostCenterFn);
  const [editing, setEditing] = useState<string | null>(null);
  const { form, check, error } = useSubmitCheck({ name: nameError(editing ?? "") });
  const archived = center.archivedAt !== null;
  const kennung = `${center.dimension.toUpperCase()} ${center.code}`;

  function saveName(event: FormEvent) {
    event.preventDefault();
    if (editing === null || !check()) return;
    void run(async () => {
      await rename({ data: { id: center.id, name: editing } });
      setEditing(null);
      await router.invalidate();
    }, "Name geändert.");
  }

  function switchArchive() {
    void run(
      async () => {
        await archive({ data: { id: center.id, archived: !archived } });
        await router.invalidate();
      },
      archived ? `Kostenstelle „${center.code}“ wieder aktiviert.` : `Kostenstelle „${center.code}“ archiviert.`,
    );
  }

  return (
    <div className="history-row">
      <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>
        <div className="mono small muted">{`${center.dimension.toUpperCase()} · ${center.code}`}</div>
        <div>{center.name}</div>
        {mitSphaeren && center.sphaere && <span className="small muted">{SPHAEREN_ZUORDNUNGEN[center.sphaere]}</span>}
        {betriebe && center.dimension === "kost1" && (
          <span className="small muted">{center.betriebId ? `Betrieb: ${betriebe.find((b) => b.id === center.betriebId)?.name}` : "Ohne Betrieb"}</span>
        )}
        {archived && <span className="small muted">Archiviert</span>}
      </div>
      {editing === null ? (
        <div className="actions">
          <button type="button" className="btn btn-sm" aria-label={`Kostenstelle ${kennung} umbenennen`} onClick={() => setEditing(center.name)}>
            Umbenennen
          </button>
          <button
            type="button"
            className="btn btn-sm"
            aria-label={`Kostenstelle ${kennung} ${archived ? "wieder aktivieren" : "archivieren"}`}
            disabled={busy}
            onClick={switchArchive}
          >
            {archived ? "Aktivieren" : "Archivieren"}
          </button>
        </div>
      ) : (
        <form ref={form} onSubmit={saveName} className="stack" style={{ minWidth: 0, maxWidth: "100%", overflowWrap: "anywhere" }} noValidate>
          <Field label={`Name von ${kennung}`} error={error("name")}>
            {(control) => <input {...control} value={editing} maxLength={80} onChange={(e) => setEditing(e.target.value)} autoFocus required />}
          </Field>
          <div className="actions">
            <button type="button" className="btn btn-sm" onClick={() => setEditing(null)}>
              Abbrechen
            </button>
            <button type="submit" className="btn btn-sm" disabled={busy}>
              Speichern
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
