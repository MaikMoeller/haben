import { execFileSync } from "node:child_process";
import { JOURNAL, journal } from "../migrationen/regel.ts";
import type { Datei, Kandidat } from "./warteschlange.ts";

type PR = Omit<Kandidat, "files"> & { changedFiles: number; files: { nodes: Datei[] } };
type Seite = {
  ref: { target: { oid: string; file: { object: { text: string } } } };
  pullRequests: { totalCount: number; nodes: PR[] };
};

const REPO = 'repository(owner:"Speicherstadt",name:"haben")';
const OFFEN = `query($endCursor: String) {
  ${REPO} {
    ref(qualifiedName:"refs/heads/main") {
      target { ... on Commit { oid file(path:"${JOURNAL}") { object { ... on Blob { text } } } } }
    }
    pullRequests(first:50, after:$endCursor, states:OPEN, orderBy:{field:CREATED_AT,direction:ASC}) {
      totalCount pageInfo { hasNextPage endCursor }
      nodes {
        number headRefName headRefOid baseRefName isCrossRepository isDraft mergeable changedFiles
        files(first:100) { nodes { path changeType } }
      }
    }
  }
}`;

// Große PRs ein zweites Mal mit dem Cursor auf den Dateien statt auf den PRs lesen.
const DATEIEN = `query($nr: Int!, $endCursor: String) {
  ${REPO} {
    pullRequest(number:$nr) {
      headRefOid baseRefName
      files(first:100, after:$endCursor) { pageInfo { hasNextPage endCursor } nodes { path changeType } }
    }
  }
}`;

function github(query: string, nr?: number) {
  const args = ["api", "graphql", "--paginate", "--slurp", "-f", `query=${query}`];
  if (nr) args.push("-F", `nr=${nr}`);
  const json = execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(json).map((seite: { data: { repository: unknown } }) => seite.data.repository);
}

function vollstaendig(pr: PR, laden: typeof github) {
  if (pr.files.nodes.length === pr.changedFiles) return pr.files.nodes;
  const seiten: { pullRequest: Pick<PR, "headRefOid" | "baseRefName" | "files"> }[] = laden(DATEIEN, pr.number);
  const dateien = seiten.flatMap(({ pullRequest }) => {
    if (pullRequest.headRefOid !== pr.headRefOid || pullRequest.baseRefName !== pr.baseRefName)
      throw new Error(`PR #${pr.number} hat sich beim Lesen geändert. Bitte erneut starten.`);
    return pullRequest.files.nodes;
  });
  if (dateien.length !== pr.changedFiles || new Set(dateien.map((f) => f.path)).size !== pr.changedFiles)
    throw new Error(`Dateiliste für PR #${pr.number} unvollständig. Bitte auf GitHub prüfen.`);
  return dateien;
}

export function migrationsstand(laden = github) {
  const seiten: Seite[] = laden(OFFEN);
  const { oid, file } = seiten[0]!.ref.target;
  const alle = seiten.flatMap((seite) => seite.pullRequests.nodes);
  if (seiten.some((s) => s.ref.target.oid !== oid || s.pullRequests.totalCount !== alle.length) || new Set(alle.map((p) => p.number)).size !== alle.length)
    throw new Error("main oder die Liste offener PRs hat sich beim Lesen geändert. Bitte erneut starten.");
  const naechste = journal(() => file.object.text).length;
  return { stand: { oid, naechste }, prs: alle.map((pr) => ({ ...pr, files: vollstaendig(pr, laden) })) };
}
