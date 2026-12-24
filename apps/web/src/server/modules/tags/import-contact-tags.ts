import { fitTagName, tagName } from "@haben/core";
import { sql } from "drizzle-orm";
import { schema, type Tx } from "../../db/index.ts";
import { ensureTags, firstByKey, withKeys } from "./tags.ts";

/*
 * Tags aus einem anderen Programm an Kontakte (#2377). Ein Umzug läuft oft mehrmals; was jemand in Haben entfernt,
 * umbenannt, zusammengeführt oder gelöscht hat, darf dabei nicht zurückkommen. Das entscheidet das Änderungsprotokoll, nicht
 * ein eigener Merker: Es kennt jeden Namen, den ein Tag je trug, und jede Zuordnung, die es je gab.
 */

export interface ImportedTags {
  /** Neue Zuordnungen in diesem Lauf */
  assigned: number;
  /** Namen, die Haben so nicht führen kann und in diesem Lauf angeglichen zugeordnet hat */
  adjusted: { from: string; name: string }[];
  /** Namen, von denen angeglichen nichts übrig bleibt */
  unusable: string[];
  /** Namen, deren Tag in Haben gelöscht oder zusammengeführt ist und die deshalb an einem Kontakt fehlen */
  gone: string[];
  /** Namen, die an einem Kontakt fehlen, weil er schon einen anderen Tag hatte, der früher so hieß */
  skipped: string[];
}

/** Je Einfügen höchstens so viele Zuordnungen; Postgres erlaubt 65535 Parameter je Anweisung */
const CHUNK = 10_000;

const a = schema.auditLog;
const t = schema.tags;
const ct = schema.contactTags;

/** Ein Tag, der für einen Namen der Quelle steht */
type NamedTag = {
  id: string;
  /** Heißt heute so, oder hieß beim Löschen so */
  last: boolean;
  exists: boolean;
};

/** Paare aus Kontakt und Tag, die es je gab, auch gelöste und die gelöschter Tags */
interface PairHistory {
  any: ReadonlySet<string>;
  /** Mit dem Namen, den der Tag bei der Zuordnung trug */
  named: ReadonlySet<string>;
}

/** Was in Haben für einen Namen der Quelle steht, das zuletzt so benannte zuerst; `target` nimmt neue Zuordnungen auf */
interface Match {
  tags: NamedTag[];
  target: string | null;
}

const joinKey = (...parts: string[]) => parts.join("/");

/** Je Tag die Zeiträume seiner Namen nach dem Änderungsprotokoll, `until` ist leer beim letzten */
const periods = sql`select ${a.rowId} as id, lower(${a.newValue} ->> 'name') as key, ${a.seq} as seq,
    lead(${a.seq}) over (partition by ${a.rowId} order by ${a.seq}) as until
  from ${a} where ${a.tableName} = 'tags' and ${a.action} in ('INSERT', 'UPDATE')`;

const list = (values: readonly string[]) =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );

async function pairHistory(tx: Tx, tagIds: readonly string[]): Promise<PairHistory> {
  if (tagIds.length === 0) return { any: new Set(), named: new Set() };
  const rows = await tx.execute<{ contactId: string; tagId: string; key: string }>(sql`with p as (${periods})
    select distinct ${a.newValue} ->> 'contact_id' as "contactId", p.id as "tagId", p.key
    from ${a} join p on p.id = ${a.newValue} ->> 'tag_id' and ${a.seq} > p.seq and (p.until is null or ${a.seq} < p.until)
    where ${a.tableName} = 'contact_tags' and ${a.action} = 'INSERT' and p.id in (${list(tagIds)})`);
  return {
    any: new Set(rows.map((row) => joinKey(row.contactId, row.tagId))),
    named: new Set(rows.map((row) => joinKey(row.contactId, row.tagId, row.key))),
  };
}

/**
 * Je Schlüssel die Tags, die dafür stehen. Ein früherer Name zählt nur, wenn der Tag unter ihm einem Kontakt zugeordnet
 * wurde: Hieß „Messe“ nur zwischendurch „Nord“, ist ein „Nord“ der Quelle ein eigener Tag.
 */
async function matchTags(tx: Tx, keys: readonly string[]): Promise<{ matches: Map<string, Match>; history: PairHistory }> {
  const rows = await tx.execute<NamedTag & { key: string }>(sql`with p as (${periods})
    select p.id, p.key, bool_or(p.until is null) as last, bool_or(${t.id} is not null) as "exists"
    from p left join ${t} on ${t.id}::text = p.id
    where p.key in (${list(keys)}) group by p.id, p.key order by max(p.seq) desc`);
  const history = await pairHistory(tx, [...new Set(rows.map((row) => row.id))]);
  const assignedAs = new Set([...history.named].map((pair) => pair.slice(pair.indexOf("/") + 1)));
  const matches = new Map<string, Match>();
  for (const { key, ...tag } of rows) {
    if (!tag.last && !assignedAs.has(joinKey(tag.id, key))) continue;
    const match = matches.get(key);
    if (match) match.tags.push(tag);
    else matches.set(key, { tags: [tag], target: null });
  }
  for (const match of matches.values()) match.target = (match.tags.find((tag) => tag.last && tag.exists) ?? match.tags.find((tag) => tag.exists))?.id ?? null;
  return { matches, history };
}

/** Fehlende Tags anlegen, aber nur zu Namen, für die in Haben noch nichts steht */
async function prepareTags(tx: Tx, nameByKey: ReadonlyMap<string, string>) {
  const known = await matchTags(tx, [...nameByKey.keys()]);
  const unknown = [...nameByKey].filter(([key]) => !known.matches.has(key)).map(([, name]) => name);
  if (unknown.length === 0) return known;
  await ensureTags(tx, unknown);
  return matchTags(tx, [...nameByKey.keys()]);
}

/**
 * Ob der Kontakt den Tag schon einmal hatte: das Ziel und einen Tag, der zuletzt so hieß, unter jedem Namen, einen früheren
 * nur unter diesem. Damit fehlt ein umbenannter und dann gelöschter Tag auch an einem Kontakt, der ihn vor dem
 * Umbenennen verlor; lieber das, als Gelöschtes zurückzuholen.
 */
function hadBefore(contactId: string, key: string, { tags, target }: Match, history: PairHistory): boolean {
  if (target !== null && history.any.has(joinKey(contactId, target))) return true;
  return tags.some((tag) => (tag.last ? history.any.has(joinKey(contactId, tag.id)) : history.named.has(joinKey(contactId, tag.id, key))));
}

/**
 * Ordnet Kontakten die Tags aus einem Umzug zu. Nimmt nie einen Tag weg und überspringt jede Zuordnung, die es in Haben
 * schon einmal gab, auch unter einem früheren Namen des Tags: Wer sie gelöst hat, will sie nicht zurück. Eine neue
 * Zuordnung zu einem umbenannten Tag landet am umbenannten, zu einem gelöschten oder zusammengeführten bleibt sie weg und
 * steht in `gone`. Hatte der Kontakt nur einen früheren Tag dieses Namens, steht der Name in `skipped`. Ungültige Namen gleicht `fitTagName` an, statt den Umzug abzubrechen.
 */
export async function importContactTags(tx: Tx, wanted: ReadonlyMap<string, readonly string[]>): Promise<ImportedTags> {
  const fitted = new Map([...new Set([...wanted.values()].flat())].map((text) => [text, fitTagName(text)]));
  const names = [...new Set([...fitted.values()].filter((name) => name !== null))];
  const unusable = [...fitted].filter(([, name]) => name === null).map(([text]) => text);
  if (names.length === 0) return { assigned: 0, adjusted: [], unusable, gone: [], skipped: [] };

  const keys = await withKeys(tx, names);
  const keyByName = new Map(keys.map(({ name, key }) => [name, key]));
  const { matches, history } = await prepareTags(tx, firstByKey(keys));

  const pairs = new Map<string, { contactId: string; tagId: string }>();
  const assignedNames = new Set<string>();
  const gone = new Set<string>();
  const skipped = new Set<string>();
  for (const [contactId, texts] of wanted) {
    for (const text of texts) {
      const key = keyByName.get(fitted.get(text) ?? "") ?? "";
      const match = matches.get(key);
      if (!match) continue;
      const { target } = match;
      if (hadBefore(contactId, key, match, history)) {
        // Hatte der Kontakt einen anderen Tag dieses Namens, ist offen, ob der heutige gewollt ist: nicht zuordnen, aber nennen
        if (target !== null && !history.any.has(joinKey(contactId, target))) skipped.add(text);
        continue;
      }
      if (target === null) {
        gone.add(text);
        continue;
      }
      pairs.set(joinKey(contactId, target), { contactId, tagId: target });
      assignedNames.add(text);
    }
  }
  const rows = [...pairs.values()];
  for (const start of Array.from({ length: Math.ceil(rows.length / CHUNK) }, (_, i) => i * CHUNK)) {
    await tx
      .insert(ct)
      .values(rows.slice(start, start + CHUNK))
      .onConflictDoNothing();
  }
  const adjusted = [...assignedNames].map((from) => ({ from, name: fitted.get(from)! })).filter(({ from, name }) => name !== tagName(from));
  return { assigned: rows.length, adjusted, unusable, gone: [...gone], skipped: [...skipped] };
}
