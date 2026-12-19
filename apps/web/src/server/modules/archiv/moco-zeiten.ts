import { isMocoActivityBilled, mapMocoActivity, type MocoProject } from "@haben/import";
import { schema } from "../../db/index.ts";
import { withMocoRequest } from "./moco.ts";
import { createTimes, sortTimes, type TimesPlan, timesPlan } from "./umzug-zeiten.ts";

/*
 * Offene Zeiten aus MOCO als Zeiteinträge (docs/moco.md#offene-zeiten), wie bei FastBill: Die Vorschau holt die abrechenbaren,
 * noch nicht abgerechneten Zeiten und deren Projekte und zeigt je Kunde Anzahl, Dauer und Summe, dazu was nicht geht.
 * Zeiten aus archivierten Projekten bleiben draußen und zählen nur. Übernehmen holt sie noch einmal und legt die Einträge an (Quelle moco, Kennung der Zeit). Abgerechnete Zeiten filtert
 * schon MOCO heraus (billed=false), sie stecken in den archivierten Rechnungen; deshalb nennt die Vorschau keine Anzahl.
 */

const SOURCE = "moco";
async function load() {
  const { activities, projects } = await withMocoRequest("Zeiten", async (client) => {
    const activityList = [];
    for await (const a of client.openActivities()) activityList.push(a);
    // Nur die Projekte der offenen Zeiten: Ein Konto hat oft Hunderte, jede Seite kostet eine Sekunde
    const ids = [...new Set(activityList.flatMap((a) => (a.project?.id == null ? [] : [String(a.project.id)])))];
    const projectList = new Map<string, MocoProject>();
    for await (const p of client.projects(ids)) projectList.set(String(p.id), p);
    return { activities: activityList, projects: projectList };
  });
  const open = activities.filter((a) => !isMocoActivityBilled(a));
  // Ein archiviertes Projekt ist in MOCO abgeschlossen; Restzeiten daran rechnet man in der Regel nicht mehr ab
  const active = open.filter((a) => projects.get(String(a.project?.id))?.active !== false);
  const sorted = await sortTimes(
    SOURCE,
    schema.contacts.mocoId,
    active.map((a) => mapMocoActivity(a, projects)),
  );
  return { sorted, archived: open.length - active.length };
}

export async function previewMocoTimes(): Promise<TimesPlan> {
  const { sorted, archived } = await load();
  return timesPlan(null, sorted, archived);
}

export async function importMocoTimes(actor: string) {
  return createTimes(actor, SOURCE, (await load()).sorted);
}
