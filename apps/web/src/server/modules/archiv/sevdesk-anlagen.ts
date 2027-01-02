import { type AssetKind, assetAccount, assetDateIssue, type Cents } from "@haben/core";
import { mapSevAsset, numberedAssetKeys, type SevAnlage, sevAnlageKeys, sevAnlageNotiz, sevAnlageRow, type SevAsset, sevKontoHinweis } from "@haben/import";
import { sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, type Db, schema, type Tx } from "../../db/index.ts";
import { legacyTakeoverCutoff, TakeoverError } from "../auswertungen/index.ts";
import { assetImportStichtagProblem, insertImportedAssets, planAssetCandidates } from "../buchhaltung/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { sha256Of } from "../../storage.ts";
import { storedSevdeskAssets } from "./sevdesk-anlagen-stand.ts";
import { hasSevdeskKey, SevdeskError, sevdeskClient } from "./sevdesk-zugang.ts";

/*
 * Anlagenverzeichnis aus sevDesk (docs/sevdesk-anlagen.md): GET /Asset als Vorschlag zum Stichtag, übernommen wie
 * „Anlage übernehmen“ mit Restbuchwert und denselben Prüfungen wie der CSV-Import. Mit API-Token kommt die Liste bei jedem
 * Aufruf frisch aus sevDesk, ohne Token aus dem letzten Abruf oder der letzten Sicherung aus der Web-Oberfläche
 * (sevdesk-anlagen-stand.ts, #3629). Übernommen werden nur bestätigte Anlagen, jede mit der Kennung aus sevDesk in der
 * Notiz, damit ein zweiter Aufruf sie als vorhanden erkennt. Gebucht wird nichts: Die Eröffnung entsteht mit der
 * ersten AfA-Buchung. Der Stichtag der offenen Posten sagt, was im Jahr des Wechsels noch in sevDesk angeschafft wurde.
 */

export interface SevdeskAssetPreviewRow {
  sevId: string;
  nummer: string;
  name: string;
  acquisitionDate: string | null;
  cost: Cents;
  usefulLifeMonths: number | null;
  openingBookValue: Cents | null;
  kind: AssetKind | null;
  kategorie: string | null;
  /** Anlagekonto in Haben für die vorgeschlagene Art; null, solange die Art fehlt */
  account: string | null;
  status: "neu" | "vorhanden" | "erledigt" | "ausgeschlossen";
  grund: string | null;
  hinweise: string[];
}

export interface SevdeskAssetPreview {
  stichtag: string;
  /** Zeitpunkt des gespeicherten Anlagenverzeichnisses; null = frisch aus sevDesk */
  stand: string | null;
  /** Prüfsumme der gezeigten Liste; eine Bestätigung gilt nur für sie */
  listHash: string;
  /** Sperrt die ganze Übernahme, etwa ein Stichtag in einem gebuchten Jahr */
  problem: string | null;
  rows: SevdeskAssetPreviewRow[];
}

function checkStichtag(stichtag: string) {
  if (!/^\d{4}-01-01$/.test(stichtag)) {
    throw new SevdeskError("Anlagen aus sevDesk übernimmt Haben zum 01.01. eines Jahres: Nur dann folgt der Restbuchwert aus dem Plan des Vorjahres.");
  }
  const late = assetDateIssue(stichtag);
  if (late) throw new SevdeskError(`Erster Tag in Haben: ${late}`);
}

/**
 * Erster Tag in Haben, wie bei den offenen Posten: der Tag nach deren Stichtag. Ein gewählter, der nicht (mehr) gilt,
 * fällt wie dort auf den vorgeschlagenen zurück.
 */
async function firstDayInHaben(q: Db | Tx, opStichtag: string | null): Promise<string> {
  const cutoff = await legacyTakeoverCutoff(opStichtag, q).catch((error: unknown) => {
    if (error instanceof TakeoverError) return legacyTakeoverCutoff(null, q);
    throw error;
  });
  return cutoff.bookingDate;
}

/** Vorschläge zum Stichtag; neu sind nur übernehmbare, die es in Haben noch nicht gibt */
async function plan(q: Db | Tx, assets: readonly SevAnlage[], kinds: ReadonlyMap<string, AssetKind>) {
  const { kontenrahmen } = await loadCompany(q);
  const offered = assets.filter((a) => a.stand === "uebernehmen");
  // Ohne Art nur die Dublettenprüfung; übernommen wird eine solche Anlage erst mit gewählter Art
  const offeredRows = offered.map((a) => sevAnlageRow(a, kinds.get(a.sevId) ?? a.kind ?? "sonstiges"));
  const offeredKeys = numberedAssetKeys(offeredRows);
  const planned = await planAssetCandidates(
    q,
    offeredRows.map((row, index) => ({ line: index, title: row.name, value: row, errors: [], keys: [...sevAnlageKeys(row.note), ...offeredKeys[index]!] })),
    // Aus sevDesk Übernommenes an der Kennung, von Hand Angelegtes an Bezeichnung, Anschaffung und Kosten
    (stock) => [...stock.flatMap((a) => sevAnlageKeys(a.note)), ...numberedAssetKeys(stock.filter((a) => sevAnlageKeys(a.note).length === 0)).flat()],
  );
  // Schon übernommen, auch wenn der Vorschlag heute anders lautet, etwa nach einem früheren Stichtag der offenen Posten
  const taken = new Set((await q.select({ note: schema.assets.note }).from(schema.assets)).flatMap((a) => sevAnlageKeys(a.note).map((k) => k.value)));
  return assets.map((a): SevdeskAssetPreviewRow & { value: (typeof planned)[number]["value"] } => {
    const kind = kinds.get(a.sevId) ?? a.kind;
    const base = {
      sevId: a.sevId,
      nummer: a.nummer,
      name: a.name,
      acquisitionDate: a.acquisitionDate,
      cost: a.cost,
      usefulLifeMonths: a.usefulLifeMonths,
      openingBookValue: a.openingBookValue,
      kind,
      kategorie: a.kategorie,
      account: kind && a.method ? assetAccount(kind, a.method, kontenrahmen) : null,
      grund: a.grund,
      hinweise: a.hinweise,
      value: null,
    };
    if (a.stand !== "uebernehmen") {
      const known = sevAnlageKeys(sevAnlageNotiz(a)).some((k) => taken.has(k.value));
      return known ? { ...base, status: "vorhanden", grund: "Schon aus sevDesk übernommen" } : { ...base, status: a.stand };
    }
    const row = planned[offered.indexOf(a)]!;
    if (row.status === "dublette") return { ...base, status: "vorhanden", grund: row.message };
    if (row.status === "fehler") return { ...base, status: "ausgeschlossen", grund: row.message };
    const konto = kind ? sevKontoHinweis(a, kind, kontenrahmen) : null;
    return { ...base, status: "neu", hinweise: konto ? [...a.hinweise, konto] : a.hinweise, value: row.value };
  });
}

/** `opStichtag`: der Stichtag der offenen Posten, wie gewählt; null = der vorgeschlagene */
export async function previewSevdeskAssets(stichtag: string, opStichtag: string | null = null): Promise<SevdeskAssetPreview> {
  checkStichtag(stichtag);
  const { list, stand, listHash } = await loadAssets();
  const firstDay = await firstDayInHaben(db, opStichtag);
  const assets = list.map((a) => mapSevAsset(a, stichtag, firstDay));
  const rows = (await plan(db, assets, new Map())).map(({ value: _, ...row }) => row);
  return { stichtag, stand, listHash, problem: await assetImportStichtagProblem(db, stichtag), rows };
}

/** Anlagenverzeichnis nach Nummer: mit Token frisch aus sevDesk, sonst der gespeicherte Stand */
async function loadAssets(): Promise<{ list: SevAsset[]; stand: string | null; listHash: string }> {
  const { list, stand } = (await hasSevdeskKey()) ? { list: await fetchAll(), stand: null } : await storedSevdeskAssets();
  // Die Kennung entscheidet bei gleicher oder fehlender Nummer, sonst hinge die Prüfsumme an der Reihenfolge der Antwort
  list.sort((a, b) => Number(a.assetNumber ?? 0) - Number(b.assetNumber ?? 0) || String(a.id).localeCompare(String(b.id)));
  return { list, stand, listHash: sha256Of(Buffer.from(JSON.stringify(list))) };
}

async function fetchAll(): Promise<SevAsset[]> {
  const client = await sevdeskClient();
  const list: SevAsset[] = [];
  for await (const asset of client.assets()) list.push(asset);
  return list;
}

export interface SevdeskAssetPick {
  sevId: string;
  /** Gewählte Art; nötig, wenn der Vorschlag keine hat */
  kind: AssetKind | null;
}

/**
 * Übernimmt die bestätigten Anlagen in einer Transaktion. Liest das Anlagenverzeichnis neu und plant in der Transaktion neu,
 * damit nichts doppelt angelegt wird; eine bestätigte Anlage, die nicht mehr neu ist oder keine Art hat, bricht alles ab.
 * `previewHash` ist der `listHash` der Vorschau: Hat sich die Liste seither geändert, gilt die Bestätigung nicht mehr.
 * Ohne Angabe entfällt diese Prüfung, die Server Function gibt sie immer mit.
 */
export async function takeOverSevdeskAssets(
  actor: string,
  stichtag: string,
  picks: readonly SevdeskAssetPick[],
  opStichtag: string | null = null,
  previewHash?: string,
): Promise<{ created: number }> {
  checkStichtag(stichtag);
  if (picks.length === 0) throw new SevdeskError("Keine Anlage ausgewählt.");
  if (new Set(picks.map((p) => p.sevId)).size < picks.length) throw new SevdeskError("Eine Anlage ist zweimal ausgewählt.");
  const { list, listHash } = await loadAssets();
  if (previewHash !== undefined && previewHash !== listHash)
    throw new SevdeskError("Seit dem Abruf haben sich die Anlagen aus sevDesk geändert. Ruf sie noch einmal ab und prüfe die Werte.");
  const kinds = new Map(picks.flatMap((p) => (p.kind ? [[p.sevId, p.kind] as const] : [])));
  return withActor(actor, async (tx) => {
    // Wie der CSV-Import: zwei gleichzeitige Übernahmen sähen die Anlagen der anderen nicht
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('haben.csv-import'))`);
    const problem = await assetImportStichtagProblem(tx, stichtag);
    if (problem) throw new SevdeskError(problem);
    const firstDay = await firstDayInHaben(tx, opStichtag);
    const rows = await plan(
      tx,
      list.map((a) => mapSevAsset(a, stichtag, firstDay)),
      kinds,
    );
    const chosen = picks.map((p) => {
      const row = rows.find((r) => r.sevId === p.sevId);
      if (!row) throw new SevdeskError(`Anlage ${p.sevId} gibt es in sevDesk nicht mehr.`);
      if (row.status !== "neu" || !row.value) throw new SevdeskError(`${row.name} (Nr. ${row.nummer}): ${row.grund ?? "nicht zu übernehmen"}.`);
      if (!row.kind) throw new SevdeskError(`${row.name} (Nr. ${row.nummer}): Art wählen.`);
      return row.value;
    });
    return { created: await insertImportedAssets(tx, chosen) };
  });
}
