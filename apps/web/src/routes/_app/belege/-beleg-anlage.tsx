import { ASSET_KINDS, ASSET_METHODS, assetAccount, type AssetKind, type AssetMethod, nurEineKategorie, usesUsefulLife, elektroAvailable } from "@haben/core";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import { Field } from "../../../components/Field.tsx";
import { RemoveButton } from "../../../components/LineHeader.tsx";
import { Nutzungsdauer } from "../../../components/Nutzungsdauer.tsx";
import { Select } from "../../../components/Select.tsx";
import { mitNummer } from "../../../lib/konto-nummer.ts";
import { useKonten } from "../../../lib/use-konten.ts";
import {
  type AnlageAngabe,
  anlageAendern,
  anlageDerPosition,
  anlageEntfernen,
  type AnlagenStand,
  anlagenName,
  jePositionEineAnlage,
  neueAnlageFuer,
  positionenDerAnlage,
} from "./-beleg-anlagen.ts";
import type { PositionState } from "./-beleg-positionen.ts";
import { VorhandeneAnlage } from "./-beleg-anlage-vorhanden.tsx";
import { mitWaehrung, positionsNummern } from "./-beleg-positionen-zellen.tsx";
import type { DocumentFormState } from "./-beleg-zustand.ts";
import type { Detail } from "./-beleg-vorschau.tsx";

/** Erstes Feld des ersten Anlageguts, für den Fokus nach Aufteilen und Entfernen: seine Bezeichnung oder die vorhandene Anlage */
const ersterName = () => document.querySelector<HTMLElement>("[data-anlage-name], .anlage-vorhanden input");

const uebernehmen = (f: DocumentFormState, stand: AnlagenStand) => {
  f.setAnlagen(stand.anlagen);
  f.setPositionen(stand.positionen);
  f.setDirty(true);
};

/** Wo der Beleg nur ein Anlagegut bucht (kontierungIssues), als Satzanfang; null, wenn mehrere gehen */
const nurEinAnlagegut = (f: DocumentFormState): string | null => {
  const grund = nurEineKategorie({ fremd: f.foreign, reverseCharge: f.reverseCharge, abrechnung: Boolean(f.abrechnung) });
  return grund && NUR_EIN_ANLAGEGUT[grund];
};
const NUR_EIN_ANLAGEGUT = {
  ig_erwerb: "Mit innergemeinschaftlichem Erwerb",
  fremdwaehrung: "Mit Fremdwährung",
  abrechnung: "Bei einer Abrechnung über einen Zeitraum",
};

/** Angaben zu den Anlagen bei Kategorie „anlage“ (#1469): eine für alle Positionen oder mehrere, je mit ihren Positionen */
export function AnlageFelder({ f, data }: { f: DocumentFormState; data: Detail }) {
  const { anlagen, positionen } = f;
  const mehrere = anlagen.length > 1;
  const aufteilbar = !f.readOnly && !mehrere && positionenDerAnlage(anlagen[0]!, anlagen, positionen).length > 1;
  const nurEine = nurEinAnlagegut(f);
  const neue = anlagen.some((a) => !a.assetId);
  const aufteilen = () => {
    uebernehmen(f, jePositionEineAnlage(anlagen, positionen));
    // Der Knopf verschwindet; weiter geht es beim ersten Anlagegut
    requestAnimationFrame(() => ersterName()?.focus());
  };
  return (
    <>
      {anlagen.map((anlage, i) =>
        mehrere ? (
          <AnlageGruppe key={anlage.key} f={f} data={data} anlage={anlage} nummer={i + 1} />
        ) : (
          <Angaben key={anlage.key} f={f} data={data} anlage={anlage} />
        ),
      )}
      {aufteilbar && !nurEine && (
        <div className="actions">
          <button type="button" className="btn" onClick={aufteilen}>
            Auf mehrere Anlagegüter aufteilen
          </button>
        </div>
      )}
      {!neue && mehrere && nurEine && (
        <p className="small muted" style={{ margin: 0 }}>
          {nurEine} bucht Haben nur ein Anlagegut. Entferne die übrigen.
        </p>
      )}
      {neue && (
        <p className="small muted" style={{ margin: 0 }}>
          {mehrere && nurEine
            ? `${nurEine} bucht Haben nur ein Anlagegut. Entferne die übrigen. Beim Buchen entsteht es im `
            : mehrere
              ? `Beim Buchen entsteht je ${anlagen.some((a) => a.assetId) ? "neuem " : ""}Anlagegut ein Eintrag im `
              : aufteilbar && nurEine
                ? `${nurEine} bucht Haben alle Positionen als ein Anlagegut. Beim Buchen entsteht es im `
                : "Beim Buchen entsteht die Anlage im "}
          <Link to="/anlagen">Anlagenverzeichnis</Link>, abgeschrieben wird ab dem Belegdatum. Degressiv gilt der Höchstsatz. Satz und Erinnerungswert änderst
          du bis zur ersten AfA an der Anlage.
          {!mehrere && !aufteilbar && !f.readOnly && !nurEine && " Stehen mehrere Anlagegüter auf der Rechnung, erfasse je Gerät eine Position."}
        </p>
      )}
    </>
  );
}

/** Eines von mehreren Anlagegütern: Nummer, Positionen und Summe im Kopf, darunter seine Angaben */
function AnlageGruppe({ f, data, anlage, nummer }: { f: DocumentFormState; data: Detail; anlage: AnlageAngabe; nummer: number }) {
  const titelId = useId();
  const eigene = positionenDerAnlage(anlage, f.anlagen, f.positionen);
  const nummern = positionsNummern(f.positionen);
  const netto = eigene.reduce((summe, p) => summe + (p.net ?? 0), 0);
  return (
    <div className="anlage-gruppe" role="group" aria-labelledby={titelId}>
      <div className="anlage-kopf">
        <strong id={titelId}>Anlagegut {nummer}</strong>
        <span className={eigene.length > 0 ? "small muted" : "field-error"}>
          {eigene.length > 0
            ? `${eigene.length > 1 ? "Positionen" : "Position"} ${eigene.map((p) => nummern.get(p.key)).join(", ")} · ${mitWaehrung(f, netto)} netto`
            : "Noch keine Position. Ordne ihm oben eine zu oder entferne es."}
        </span>
        {!f.readOnly && (
          <RemoveButton
            name={`Anlagegut ${nummer} entfernen`}
            tip={`Anlagegut ${nummer} entfernen`}
            onClick={() => uebernehmen(f, anlageEntfernen(f.anlagen, f.positionen, anlage.key))}
            danach={ersterName}
          />
        )}
      </div>
      <Angaben f={f} data={data} anlage={anlage} platzhalter={anlagenName(anlage, eigene)} />
    </div>
  );
}

/** Eine vorhandene Anlage oder die Angaben zu einer neuen */
function Angaben({
  f,
  data,
  anlage,
  platzhalter = "",
}: {
  f: DocumentFormState;
  data: Detail;
  anlage: AnlageAngabe;
  /** Name, den Haben ohne Eingabe nimmt */
  platzhalter?: string;
}) {
  const aendern = (patch: Partial<Omit<AnlageAngabe, "key">>) => f.touch(f.setAnlagen)(anlageAendern(f.anlagen, anlage.key, patch));
  return (
    <>
      <VorhandeneAnlage anlage={anlage} vorhandene={data.vorhandeneAnlagen} readOnly={f.readOnly} gebucht={f.locked} onChange={aendern} />
      {/* Bezeichnung, Art und Abschreibung einer vorhandenen Anlage stehen fest */}
      {!anlage.assetId && <NeueAnlage f={f} data={data} anlage={anlage} platzhalter={platzhalter} aendern={aendern} />}
    </>
  );
}

/** Bezeichnung, Art, Abschreibung und Nutzungsdauer einer Anlage; Vorschläge laut AfA-Tabelle */
function NeueAnlage({
  f,
  data,
  anlage,
  platzhalter,
  aendern,
}: {
  f: DocumentFormState;
  data: Detail;
  anlage: AnlageAngabe;
  platzhalter: string;
  aendern: (patch: Partial<Omit<AnlageAngabe, "key">>) => void;
}) {
  const konten = useKonten();
  return (
    <>
      <Field label="Bezeichnung der Anlage" style={{ gridColumn: "1 / -1" }}>
        {(control) => (
          <input
            {...control}
            data-anlage-name
            value={anlage.name}
            onChange={(e) => aendern({ name: e.target.value })}
            placeholder={platzhalter || "z. B. VW Passat, MacBook Pro"}
            maxLength={200}
          />
        )}
      </Field>
      <Field label="Art">
        {(control) => (
          <select {...control} value={anlage.kind} onChange={(e) => aendern({ kind: e.target.value as AssetKind })}>
            {Object.entries(ASSET_KINDS).map(([value, k]) => (
              <option key={value} value={value}>
                {mitNummer(k.label, konten && assetAccount(value as AssetKind, anlage.method, konten.kontenrahmen))}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Abschreibung">
        {(control) => (
          <select {...control} value={anlage.method} onChange={(e) => aendern({ method: e.target.value as AssetMethod })}>
            {Object.entries(ASSET_METHODS)
              .filter(([value]) => value !== "elektro" || (anlage.kind === "kfz" && elektroAvailable(data.rechtsform)) || value === anlage.method)
              .map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
          </select>
        )}
      </Field>
      {usesUsefulLife(anlage.method) && <Nutzungsdauer kind={anlage.kind} years={anlage.years} onYears={(years) => aendern({ years })} disabled={f.readOnly} />}
    </>
  );
}

/** Zu welchem Anlagegut eine Position gehört, unter ihren Feldern; erst ab zwei Anlagegütern */
export function AnlagegutWahl({ f, p, nummer }: { f: DocumentFormState; p: PositionState; nummer: number }) {
  const { anlagen, positionen } = f;
  if (f.category !== "anlage" || p.category !== "anlage" || anlagen.length < 2) return null;
  const eintraege = anlagen.map((a, i) => {
    const name = anlagenName(a, positionenDerAnlage(a, anlagen, positionen));
    return { value: String(a.key), label: `Anlagegut ${i + 1}${name && `: ${name}`}` };
  });
  const neu = { key: "neu", label: "Weiteres Anlagegut", icon: "plus" as const, run: () => uebernehmen(f, neueAnlageFuer(anlagen, positionen, p.key)) };
  return (
    <Field className="feld-zelle position-anlagegut" label="Gehört zu">
      {(control) => (
        <Select
          id={control.id}
          label={`Gehört zu, Position ${nummer}`}
          value={String(anlageDerPosition(p, anlagen)?.key)}
          options={eintraege}
          actions={nurEinAnlagegut(f) ? [] : [neu]}
          disabled={f.readOnly}
          onChange={(key) => f.updatePosition(p.key, { anlage: Number(key) })}
        />
      )}
    </Field>
  );
}
