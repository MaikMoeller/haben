# Notes for Claude

Haben: self-hosted bookkeeping for freelancers (invoices with ZUGFeRD/XRechnung, receipts, bank
reconciliation, EÜR, VAT returns to ELSTER). TanStack Start app in `apps/web`, logic without a
database in `packages/core`, ELSTER in `packages/elster`, bank and DATEV import in `packages/import`,
documents (invoice PDF with Typst, mapping to the EN 16931 model) in `packages/dokumente`. Shared with other
apps in `Speicherstadt/bausteine`, installed as release tarballs: the e-invoice format (`@speicherstadt/einvoice`),
`@speicherstadt/gobd-kern`, auth, mail and MCP building blocks (`entwicklung.md`: Pakete aus bausteine).

The rules live once, in `docs/entwicklung.md` (building), `docs/mitwirken.md` (contributing) and, for the UI, `DESIGN.md` (German, also for people); the skills in `.agents/skills/`
have the steps (synced skills from [Werkbank](https://github.com/Speicherstadt/werkbank) are listed in `.agents/skills/.werkbank.json`, project additions live in `projekt.md` next to `SKILL.md`). This file says where to look and what must never happen. Read the sections that touch
the change before starting.

## Where to look

| Topic | Section in `docs/` | Skill |
| --- | --- | --- |
| Setup, commands, tests and what they skip | `entwicklung.md`: Lokale Umgebung, Mit Docker Compose, Befehle, Tests | `checks` |
| Cents, GoBD, audit, secrets, modules, ERiC, code style, sources | `entwicklung.md`: Konventionen | |
| UI, buttons, dialogs, themes | `DESIGN.md` (repo root) | |
| Schema and migrations | `entwicklung.md`: Migrationen | |
| What a pull request contains, branch, title, commits, agent marker | `mitwirken.md` | `beitrag` |
| Screenshots of a change to the look | `mitwirken.md` | `pr-screenshots` |
| Audit of the interface or review of a UI pull request (design critique, accessibility, Web Interface Guidelines) | `DESIGN.md`, `barrierefreiheit.md` | `design-pruefen` |
| Judge a contribution (do we want it, built from the sources and correct, simplest solution, rules): own pull request as self-check, someone else's as maintainer | `mitwirken.md`: Beiträge annehmen | `beitrag-pruefen` |
| Which checks a pull request needs, review and merge | `mitwirken.md`: Welche Prüfungen nötig sind, Review | `tdd-review`, `doku-pruefen`, `sicherheit-pruefen`, `design-pruefen` |
| Work through all open pull requests, ranked from easiest to merge | `mitwirken.md`: Beiträge annehmen, Review | `prs-abarbeiten` |
| Pushing to someone else's fork (fixes, additions), above all from a cloud session | `mitwirken.md`: Review | `fork-pushen` |
| Issues and labels | `mitwirken.md`: Issues schreiben | `issue-schreiben` |
| Roadmap board (GitHub Project) | `mitwirken.md`: Etwas übernehmen, Vom Issue zum Release | `board-pflegen` |
| Releasing a version | `entwicklung.md`: Veröffentlichen, Release Candidates | `release` |
| Yearly official values (PAP, social insurance, ERiC, taxonomy, laws) | `entwicklung.md`: Jahreswerte | `jahreswerte` |
| New bank or payment provider (API adapter, file format) | `entwicklung.md`: Neues Bankformat, Neuer Zahlungsdienstleister | `anbindung-hinzufuegen` |
| Quick search (command palette): new group, field or action | `architektur.md`: Schnellsuche, `suche.md` | `schnellsuche-erweitern` |
| New or changed keyboard shortcut | `DESIGN.md`: Tastenkürzel, `barrierefreiheit.md` | `tastenkuerzel-hinzufuegen` |
| Bug whose cause is unclear: a check that fails on it first, then hypotheses, then the fix | | `fehler-eingrenzen` |
| Question the person about a plan or larger issue before building | | `vorhaben-klaeren` |
| Writing or changing a skill (description, `references/`) | `entwicklung.md`: Befehle, „Skills“ | |
| Who may merge what | `mitwirken.md`: Wer mergt was | |
| Rules a script checks | `regeln-skripte.md`; `mitwirken.md`: Automatische Prüfungen der Regeln | |

Modules, the audit hash chain and seals: `docs/architektur.md`, tables: `docs/architektur-datenmodell.md`; the user page of the area
(`rechnungen.md`, `bank.md`, `umsatzsteuer.md`, …) for behaviour. README links point to the site
(<https://haben.app/>), not to `docs/*.md`.

## Never

- Floats for money: amounts in whole cents, tax rates in basis points, quantities in thousandths.
- Weaken a GoBD lock or seal, rename or recompute a sealed column, change an existing migration, write
  `drizzle/meta/` by hand.
- Store a secret outside a `ciphertext` column; run ERiC in the app process.
- Point tests at a database with real data; skip, weaken or delete a test to get green; report a skipped
  test as passed.
- Push to `main` (only exception: repairing a red `main`, by or on instruction of the maintainer, `mitwirken.md`: Wer mergt was), rewrite a contributor's commits, merge (only a maintainer, or a collaborator with the maintainer's approval), review your own code.
- Create or comment on issues and pull requests without being asked.
- Add a dependency (any `package.json`) without trying own code first and naming the reason per package under „## Neue Abhängigkeiten“ in the pull request (`entwicklung.md`: Konventionen).
- Stop the user's processes or touch their `haben-dev` compose project; work around `sudo`.

## With every change

- Leave every file you touch cleaner than you found it (flaky test, long function, dead code), without changing behavior, and list it under „Aufgeräumt“ in the PR (`mitwirken.md`, Pfadfinder-Regel).
- Tests for what changed: Vitest, Postgres tests next to the module, Playwright for what a user clicks; a bug
  fix starts with a failing test; SKR03 and SKR04, Ist and Soll for bookings and tax, each covered, not every
  combination against Postgres (`mitwirken.md`).
- Docs in `docs/` in the same pull request, short and for people: steps for agents go into a skill, internals of a script into its comments, no sentences that only repeat, announce or sum up (`entwicklung.md`: Befehle, "Kurz halten"); the README only when a feature area or its one-line summary changes.
- Reference issues with `Umgesetzt #…` (done) or `Refs #…` (part), never `Closes`/`Fixes`: the release closes them, not the merge (`mitwirken.md`).
- A change to the look: take the "before" screenshots before touching the UI (`pr-screenshots`).
- A design rule changes: `DESIGN.md` changes in the same pull request.
- New data for the document templates: describe each field in the field contract (`packages/dokumente/src/layout-schema.ts`), then `bun scripts/feldvertrag/schreiben.ts` rewrites the `belegvorlage` skill and `docs/belegvorlagen.md`. Never remove, rename or retype a field of a released contract version; custom layouts depend on it (`docs/belegvorlagen.md`).
- Checks green before every push, skipped tests reported (`checks`); then check CI. Full Vitest suite once before the first push of a pull request, after that (fixes, review, rebase) only what the new commits touch; all E2E tests only in CI, locally just new and touched specs; fixes of a round go out in one push, also from a review (`mitwirken.md`).
- Before a push: is the branch's pull request still open? If merged, start again from `origin/main`.
- The pull request description becomes the squash commit message on `main`: update it with every push that changes what the PR does or how it was checked, also after review fixes and rebases.
- Before the merge every check the table in `mitwirken.md` (Welche Prüfungen nötig sind) names for the change, by subagents that did not write it: `beitrag-pruefen` first, then the rest in parallel; one subagent may take several.

## Working style

- German for code comments, docs, commit messages, pull requests and everything the user sees. Language of
  names: a new name follows its neighbours (`entwicklung.md`: Konventionen, "Namen").
- Functional, no classes (except the `UserError` subclasses); a file past ~400 lines and a function past ~80
  get split (`entwicklung.md`: Konventionen).
- Writes go through `withActor`; a new table gets an audit trigger (nothing checks this automatically).
- Uncommitted changes you did not make belong to someone else (often another agent): keep to your own scope (cleaning up committed code in files you touch is part of it); on a conflict with them, stop and ask.
- Bun, not Node, npm or pnpm: `bun run test` runs Vitest, `bun test` would be Bun's own runner.
- Server functions in `server/functions/` stay thin: `authMiddleware`, Zod, then a call into
  `server/modules/`; another module only through its `index.ts`.
- Name the source (EN 16931, ERiC docs, DATEV format and SKR03/SKR04 charts; law over DATEV) where it settles a detail; clone GitHub sources
  shallowly into the scratchpad.
- Use other ports for tests (E2E takes 3100 and the ports above it listed in `apps/web/e2e/durchlaeufe.ts`; SSO 3216 to 3218 in `playwright.sso-only.config.ts` (Haben behind TLS on 3219 in the production run), 3217 is the Firmenportal (behind TLS on 3221 in the production run), 3220 the Firmenportal in `sso-firmenportal-abmelden.spec.ts`, 3222 a second Haben for `sso-firmen.spec.ts` in the production run (behind TLS on 3223)); agents run E2E on `E2E_PORT` 4100, 4300, …; tests share one test Postgres with own database names per agent, a dev server gets an own compose project (`checks`).
