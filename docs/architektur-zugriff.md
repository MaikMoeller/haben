---
title: "Architektur: Zugriffsschutz, MCP und API"
description: >-
  Wie Haben jeden Zugriff prüft: Server Functions und Routen, der MCP-Endpunkt, die REST-API und das
  Adressbuch per CardDAV.
# Für Entwickler: nicht in der Suche der Website (entwicklung.md, „Navigation und Suche“)
search:
  exclude: true
---

# Zugriffsschutz

Geschützt wird an vier Stellen:

- **Seiten:** Die Layout-Route `_app` leitet ohne Sitzung auf `/login` bzw. vor der Einrichtung auf `/setup` um, die Steuerberatung von jeder Seite außer ihren eigenen (`steuerberatungSieht` in `src/lib/rollen.ts`) auf `/steuerberatung`, `vertrieb` von jeder Seite außer seinen (`vertriebSieht`) auf `/angebote`. Die Navigation zeigt beiden nur ihre Seiten; Knöpfe für Gesperrtes fehlen. Das ist Bequemlichkeit, kein Schutz.

    `beforeLoad` fragt den Anmeldestatus (`getAuthState`) bei jedem Seitenwechsel und nach `router.invalidate` am Server ab. Ändert eine Navigation nur die Suchparameter (Suche und Filter einer Liste, auch beim Vorladen), gilt der Stand der angezeigten Seite weiter (`src/lib/anmeldestatus.ts`); Abmelden und Verlassen des Layouts verwerfen ihn.

    Derselbe Stand bringt mit, was viele Seiten brauchen (Rechtsform, Kontenrahmen, Firma, den heutigen Tag vom Server). Komponenten lesen ihn mit `getRouteApi("/_app").useRouteContext()`, statt ihn als Prop durchzureichen, den Tag mit `useHeute()` (`src/lib/heute.ts`).

    Was zu einer Berechnung des Loaders passen muss (Fristen, Mahnungen, Zeiträume, der Kleinunternehmerstatus an einem Leistungstag), bleibt im Loader, weil der bei geänderten Suchparametern neu rechnet und der Stand nicht.

    Eine am Server beendete Sitzung führt deshalb erst beim nächsten Seitenwechsel zur Anmeldung oder wenn ein Loader mit 401 ablehnt (etwa beim Monatswechsel im Journal); andere Server Functions lehnen bis dahin nur mit 401 ab. Beim Loader prüft die Fehlerseite (`SeitenFehler`) das Layout per `router.invalidate` neu, höchstens einmal in zehn Sekunden, und es leitet wie beim Seitenwechsel um.

- **Server Functions:** Jede Server Function mit Daten hängt genau eine von vier Middlewares an (`apps/web/src/server/middleware.ts`): `authMiddleware` lässt nur Inhaber durch und ist die Vorgabe; `readMiddleware` lässt auch die Steuerberatung durch und steht nur an lesenden GET-Funktionen. `verkaufMiddleware` lässt Inhaber und `vertrieb` durch, auch schreibend; `verkaufLesenMiddleware` an GET zusätzlich die Steuerberatung.

    Alle lesen die Sitzung über `sessionUser` (`server/rollen.ts`), das gesperrte Konten und unbekannte Rollen als nicht angemeldet behandelt, und legen das Konto mit Rolle in den Kontext. Abgelehnt wird ohne Sitzung mit 401, ohne Recht mit 403. Eine neue Server Function ist also ohne Zutun nur für Inhaber.
- **Nur lesen:** Für die Steuerberatung läuft der Handler zusätzlich in `runReadOnly` (`server/db/actor.ts`, `AsyncLocalStorage`): `withActor` lehnt dort jede Transaktion ab. Rutscht in eine lesende Funktion doch ein Schreibvorgang mit Audit-Eintrag, schreibt er für die Steuerberatung nichts. Aufräumen beim Lesen (ein nach einem Neustart hängender Beleg auf „läuft“) lässt `getDocument` dann aus.
- **API-Routen:** Jede API-Route mit Sitzung prüft den Zugriff und antwortet sonst mit 401 bzw. 403: Routen nur für Inhaber rufen `requireUser(request, "inhaber")` (`server/rollen.ts`), Routen, die auch die Steuerberatung abruft (Dateien und Exporte), stehen in `lesend` (`server/lese-route.ts`).

    `lesend` lässt Handler und Body für die Steuerberatung in `runReadOnly` laufen wie die Middleware; ein Schreibversuch im Handler ergibt 403, einer im gestreamten Body (Jahresarchiv) bricht den Download ab. Damit der Rahmen auch beim Streamen gilt, erzeugt eine Hülle jeden Teil des Bodys darin; der Body der Steuerberatung kommt deshalb immer gestreamt, ohne Content-Length.

    Inhaber und `vertrieb` laufen ohne Rahmen: Der DATEV-Export hält sich selbst (`datev_exports`) und neue Personenkonten nur für den Inhaber fest; der Steuerberatung lehnt er einen Stapel mit neuen Nummern ab, bevor er schreibt.

    Fehlen die Firmendaten, legt `loadCompany` sie beim Lesen an; für die Steuerberatung lehnt der Rahmen das ab (403), bei Server Functions wie bei Routen. Ausnahmen mit eigenem Token statt Sitzung sind das Kalender-Abo, `/api/mcp`, die REST-API unter `/api/v1` und das Adressbuch unter `/api/carddav`; deren Tokens legt nur ein Inhaber an.

`rollen.test.ts` liest alle Server Functions und API-Routen aus dem Quelltext und bricht ab, wenn

- eine POST-Funktion nicht `authMiddleware` nimmt und nicht in der Liste von `vertrieb` steht,
- eine Funktion mit `readMiddleware` nicht GET ist oder nicht in der geprüften Liste steht,
- eine Route die Sitzung an der Rollenprüfung vorbei liest,
- eine Route der Steuerberatung nicht `lesend` nimmt (sondern „lesen“ selbst prüft oder den Rahmen selbst setzt)
- oder die Liste der Routen für die Steuerberatung sich ändert.

`requireUser` nimmt nur „inhaber“ oder „verkauf“, das prüft auch der Typ. Wer der Steuerberatung etwas Neues zeigen will, ergänzt die Liste in `rollen.test.ts` bewusst.

`zugang.test.ts` prüft gegen Postgres Einladung, Rollen, Middleware und Routen zum Lesen für beide Rollen, Sperren und Audit, `mehrere-inhaber.test.ts` das Miteinander mehrerer Inhaber, `inhaber-schutz.test.ts` die Trigger dazu mit zwei gleichzeitigen Verbindungen; `lese-route.test.ts` den Rahmen beim gestreamten Body.

Dazu kommt ein Schutz vor Anfragen fremder Seiten (CSRF):

- Das Sitzungscookie ist `SameSite=Lax`, und `createCsrfMiddleware` in `start.ts` lehnt jede schreibende Anfrage (alles außer GET, HEAD, OPTIONS) ab, deren `Sec-Fetch-Site` nicht `same-origin` ist oder deren `Origin` bzw. `Referer` nicht zu `BETTER_AUTH_URL` passt (`server/csrf.ts`). Das hält auch Seiten auf Nachbar-Subdomains derselben Domain ab.
- `/api/mcp` und das Teilen-Ziel `/api/belege/teilen` prüfen selbst.
- Dieselbe Prüfung gilt beim Lesen für `/api/rechnungen-zip` und `/api/belege-zip`, weil ihre Antwort an einer freien Suche hängt. Eine eingetippte Adresse geht durch (`Sec-Fetch-Site: none`).
- `/api/v1/…` ist ausgenommen, weil die REST-API das Sitzungscookie gar nicht liest, nur das Token im Header; eine fremde Seite erbt dort also keine Rechte.
- `/api/carddav/…` bleibt in der Prüfung: Adressbuch-Apps schicken keinen der drei Header und kommen durch, eine fremde Seite im Browser nicht.

## MCP-Endpunkt

KI-Assistenten melden sich an `/api/mcp` nicht mit der Sitzung an, sondern mit einem API-Token oder dem Access-Token einer OAuth-Verbindung (Connector, `server/modules/mcp/oauth.ts`) als Bearer-Header (siehe [KI-Assistenten](ki-assistenten.md)). `routes/api/mcp.ts` reicht jede Anfrage an `handleMcpRequest` (`server/modules/mcp/`) weiter.

Der Endpunkt ist zustandslos (Streamable HTTP mit JSON-Antworten, nur POST): `authenticateMcp` prüft das Token gegen den SHA-256 in `mcp_tokens` und ob der Zugang eingeschaltet ist, dann beantwortet `@speicherstadt/mcp` (`createMcpEndpoint` auf `@modelcontextprotocol/server`, mit genauer `Origin`-Prüfung gegen DNS-Rebinding; `mcp-sdk.test.ts` prüft den Endpunkt mit dem Client des offiziellen SDK) die Anfrage mit den Werkzeugen, die die Rechte des Tokens erlauben.

- Die lesenden Werkzeuge (`MCP_TOOLS` in `tools.ts`, Gruppen in den Dateien daneben) rufen nur die `index.ts` der Module auf und laufen in `runReadOnly`.
- Die schreibenden für Entwürfe (`ENTWURF_TOOLS` in `server/modules/api/ki-entwuerfe.ts`, Recht `haben:entwuerfe`) rufen die Handler der REST-API auf. Weil das Modul `api` über `mcp` steht, übergibt sie die Route; ohne sie liest der Endpunkt nur.
- Der Bankabruf (`BANKABRUF_TOOLS` in `mcp/bankabruf.ts`, Recht `haben:bankabruf`) ruft dieselben Funktionen wie „Jetzt abrufen“ auf, FinTS ohne TAN (`fintsAbrufenOhneTan`). Auch ihn übergibt die Route.
- Ein Entwurf des Assistenten trägt die externe Referenz `_haben-ki-assistent` mit `<Token-ID>:<Kennung>` (`mcp/entwurf-herkunft.ts`). Mit führendem Unterstrich nimmt die REST-API die Quelle nicht an, und kein Token schreibt solche Entwürfe fest oder mahnt sie.
- Eine OAuth-Verbindung bekommt `haben:lesen` und dazu nur, was der Inhaber auf der Zustimmungsseite anhakt (`OAUTH_EXTRA_SCOPES`); welche Rechte der Client in `scope` nennt, zählt nicht.
- Ein OAuth-Client registriert sich nur mit der [Rückleitung von Claude](https://claude.com/docs/connectors/building/authentication) (`…/api/mcp/auth_callback`, ganzer Pfad) oder einer Loopback-Adresse (`mcp/oauth-redirect.ts`). Höchstens 50 Clients ohne Verbindung bleiben, ein neuer verdrängt den ältesten.
- Jeder Aufruf landet ohne Inhalte in `mcp_calls`.
- Alles hinter `authenticateMcp` kennt nur den Zugang mit seinen Rechten, nicht die Art der Anmeldung.

## REST-API

Die REST-API unter `/api/v1` ([REST-API](api.md)) nimmt dieselben Tokens. `routes/api/v1/$.ts` reicht jede Anfrage an `handleApiRequest` (`server/modules/api/`). Welche Endpunkte es gibt, steht in einer Tabelle (`routes.ts`): Methode, Pfad, nötiges Recht, Handler und was die Beschreibung über sie sagt.

Der Router ordnet den Pfad zu, prüft Token (`authenticateMcp`), Rate (dasselbe Fenster wie MCP) und Recht (`hasScope`, schreiben schließt lesen ein; nennt ein Endpunkt `alternativeScopes`, genügt eines der Rechte), liest den JSON-Body und ruft den Handler; jeder Aufruf landet ohne Inhalte in `mcp_calls`, Änderungen stehen mit dem Akteur `api:<Token-ID>:<Name des Tokens>` im Audit-Log.

Der Name allein ist nicht eindeutig (frei wählbar, nach Widerruf und Neuanlage oft gleich); die ID (UUID aus `mcp_tokens`, feste Länge, vorn) macht den Akteur eindeutig und führt im selben Audit-Log über `token_events` zu Anlage, Verantwortlichem und Widerruf des Tokens. Einträge von vor dieser Änderung tragen `api:<Name des Tokens>` und bleiben so, denn das Audit-Log ist eine Hash-Kette.

Die Handler prüfen die Eingabe zuerst mit einem strengen Schema der API (unbekannte Felder sind ein Fehler), dann mit dem Schema der Oberfläche (`contactSchema`, `draftSchema`) samt deren Vorgaben, und rufen die `index.ts` der Module, etwa `stammdaten`, `rechnungen` und `belege`.

Festschreiben samt Versand (`rechnungen:festschreiben`), Mahnen (`rechnungen:mahnen`), Festschreiben von Lieferscheinen (`lieferscheine:festschreiben`), Ändern (`belege:bearbeiten`) und Buchen (`belege:buchen`) von Belegen und Herunterladen ihrer Dateien (`belege:dateien`) brauchen eigene Rechte.

Die OpenAPI-3.1-Beschreibung unter `/api/v1/openapi.json` entsteht beim ersten Abruf aus der Tabelle und den Zod-Schemas (`z.toJSONSchema`, JSON Schema 2020-12); die Tests prüfen die Antworten gegen dieselben Schemas.

Die externe Referenz eines Entwurfs (`invoices.external_source`, `external_id`) macht das Anlegen idempotent: `createDraftForReference` liefert eine vorhandene Rechnung mit derselben Referenz, und kommen zwei Anfragen gleichzeitig, fängt der eindeutige Index `invoices_external_ref` die zweite ab, die dann die erste liefert.

Eine stornierte Rechnung behält ihre Referenz. Der Index geht deshalb auch über den Zähler `external_sequence`: Die erste Rechnung hat 0, eine neue mit derselben Referenz bekommt den nächsten, aber nur, wenn die vorige storniert ist (`external-sequence.ts`). Ebenso zählt er bei Rechnungen aus dem Fremdsystem, sobald die [Übernahme zurückgenommen](rechnungen-fremdsystem.md#falsch-übernommen) ist: Dort geht auch der eindeutige Index der Nummer über ihn, damit dieselbe Nummer noch einmal möglich ist. Der Zähler bleibt intern; wer nach der Referenz sucht, bekommt die Rechnung mit dem höchsten.

Die drei Spalten sind gewöhnliche Spalten der versiegelten Tabelle: Das Siegel einer ab jetzt festgeschriebenen Rechnung schließt sie ein (den Zähler seit Format 8), ältere Siegel behalten ihre Spaltenliste und bleiben gültig; an ihren Zeilen erwartet die Prüfung den Zähler 0.

Belege aus der API (`POST /api/v1/belege`, multipart/form-data mit eigener Grenze je Endpunkt statt der 1 MB für JSON) gehen durch `uploadDocument` wie ein Upload in Haben: dieselbe Prüfung der Datei (`documentFileProblem`), Ablage unter dem SHA-256, E-Rechnung lesen oder KI-Auslesung im Hintergrund, Status `neu`.

Ein mitgeschickter OCR-Text (`ocrText`) steht mit eigener Herkunft in `file_texts` und geht als fremder Text gekennzeichnet in die Nutzernachricht der Auslesung, nie in die Anweisung.

Die Referenz (`documents.external_source`, `external_id`) wird nur beim Anlegen gesetzt. `uploadDocument` sucht zuerst nach ihr, dann nach dem Hash; fängt der eindeutige Index `documents_external_ref` eine gleichzeitige Anfrage ab, gilt der Beleg der anderen. Ob ein vorhandener Beleg zur Anfrage passt (gleiche oder keine Referenz: `200`, sonst `409`), entscheidet der Handler.

Wie bei Rechnungen sind die Spalten gewöhnliche Spalten der versiegelten Tabelle: Ein ab jetzt gebuchter Beleg schließt sie in sein Siegel ein, der Trigger `documents_locked` sperrt sie mit dem Beleg; Siegel älterer Belege bleiben gültig.

## Adressbuch per CardDAV

Adressbuch-Apps kennen nur Benutzer und Passwort. Unter `/api/carddav` (`routes/api/carddav/$.ts`, `server/modules/carddav/`) prüft `authenticateBasicToken` darum HTTP Basic: Das Passwort ist ein API-Token (`hb_`, kein OAuth-Access-Token), der Benutzername zählt nicht. Danach gilt dieselbe Prüfung wie bei `authenticateMcp`, dazu das Recht `adressbuch:lesen`, ein eigenes Rate-Limit (300 Anfragen je Minute, weil der erste Abgleich viele kleine Abrufe macht) und `mcp_calls` für fehlgeschlagene Aufrufe (erfolgreiche Abgleiche aktualisieren nur `last_used_at`, damit sie die 20 Einträge von MCP und REST nicht verdrängen).

Ein API-Token per Basic nimmt nur dieser Endpunkt an; `/api/oauth/token` liest Basic nur für Client-ID und Secret.

- `/.well-known/carddav` leitet mit 301 auf `/api/carddav/` (RFC 6764).
- Antworten nach RFC 4918 (PROPFIND, Multistatus), RFC 6578 (`sync-collection`) und einer Teilmenge von RFC 6352 mit Karten in vCard 3.0 (RFC 2426): Die Reports `addressbook-multiget` und `sync-collection` genügen den Adressbüchern zum Abgleich, `addressbook-query` und ACL fehlen.

  Das Adressbuch entsteht aus den Kontakten und gilt zehn Sekunden, damit die vielen kleinen Abrufe eines Abgleichs es nicht jedes Mal neu bauen; ETag ist ein Hash der Karte, CTag und Sync-Token ein Hash über alle Karten, ohne eigene Tabelle.
- Ohne Verlauf beantwortet `sync-collection` ein älteres Token mit allen Karten und jedem Kontakt und Ansprechpartner ohne Karte als 404. Das ist vollständig, weil Haben gelöschte Kontakte und Ansprechpartner aus dem Audit-Log dazunimmt; dass auch unveränderte Karten kommen, geht über RFC 6578 hinaus, die App bestätigt sie nur.
- Grenzen: Der Handler liest höchstens 1 MB (`readBodyLimited`), Pfade und hrefs über 512 Zeichen gibt es nicht, je Anfrage gelten höchstens 100 Eigenschaften mit zusammen 5.000 Zeichen. Der XML-Leser (`dav-xml.ts`) nutzt `fast-xml-parser` mit abgeschalteter Entitäten-Auflösung, lehnt DTDs ab und begrenzt Zahl und Verschachtelungstiefe der Tags.
- Schreibende Methoden (PUT, DELETE, PROPPATCH, MKCOL …) bekommen 403.
