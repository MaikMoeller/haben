---
title: "Single Sign-on mit OpenID Connect"
description: >-
  Haben im SSO-Modus betreiben: Anmeldung über OpenID Connect (etwa Authelia), Rollen aus Gruppen, Umstellen und zurück.
---

# Single Sign-on mit OpenID Connect

Haben kennt zwei strikt getrennte Betriebsarten:

| | Standardmodus (`OIDC_ONLY=false`, Vorgabe) | SSO-Modus (`OIDC_ONLY=true`) |
| --- | --- | --- |
| Anmeldung | Passkeys oder Passwort, beim Passwort optional [Authenticator-App](einrichtung.md#anmeldung-mit-authenticator-app) | ausschließlich OIDC, etwa Authelia |
| Inhaber | der erste mit Einrichtungscode, [weitere](steuerberatung.md#weitere-inhaber) per Einladung | jedes Mitglied der Inhaber-Gruppe, auch mehrere |
| Weitere Zugänge | per Einladung, Sperren und Entfernen in Haben | automatisch bei der ersten Anmeldung, Rolle aus der Gruppe |
| Verwaltung | **Einstellungen › Sicherheit** | Gruppen im Anmeldedienst; **Einstellungen › Zugänge** zeigt nur an |

Einen gemischten Modus gibt es nicht. Vorhandene `OIDC_*`-Werte allein schalten SSO nicht ein; im Standardmodus sind sämtliche OIDC-Wege gesperrt, im SSO-Modus sämtliche lokalen Anmelde- und Kontowege, auch bei direkten API-Aufrufen.

So richtest du den SSO-Modus ein:

1. **Anbieter:** einen vertraulichen Client und die Gruppen für Inhaber und Steuerberatung, auf Wunsch eine für Angebote und Rechnungen, anlegen ([Authelia](#authelia-konfigurieren), [andere Anbieter](#scopes-und-andere-anbieter)).
2. **Haben:** `OIDC_ONLY=true` und die `OIDC_*`-Werte setzen ([Haben konfigurieren](#haben-konfigurieren)).
3. **Anmelden:** Eine neue Instanz richtet die erste Anmeldung eines Inhabers ein ([Einrichten und anmelden](#einrichten-und-anmelden)); bei einer bestehenden ordnest du vorher die Konten zu, die weiterverwendet werden sollen ([Bestehende Instanz umstellen](#bestehende-instanz-umstellen)).

## Haben konfigurieren

```dotenv
# false: ausschließlich lokale Anmeldung
# true: ausschließlich SSO
OIDC_ONLY=true

OIDC_ISSUER=https://auth.example.de
OIDC_CLIENT_ID=haben
OIDC_CLIENT_SECRET=<urspruengliches-clientsecret>
OIDC_DISPLAY_NAME=Authelia

OIDC_GROUPS_CLAIM=groups
OIDC_GROUP_INHABER=haben-inhaber
OIDC_GROUP_STEUERBERATUNG=haben-steuerberatung
OIDC_GROUP_VERTRIEB=haben-vertrieb
```

- **Pflicht:** Mit `OIDC_ONLY=true` sind Issuer, Client-ID, Clientsecret und die Gruppen für Inhaber und Steuerberatung Pflicht (`OIDC_GROUP_VERTRIEB` ist optional); fehlt etwas, startet Haben nicht.
- **Gruppen:** Sie müssen verschieden sein und werden exakt verglichen (Groß-/Kleinschreibung zählt, keine Leerzeichen am Rand).
- `OIDC_GROUPS_CLAIM` nennt einen einzelnen Claim auf oberster Ebene, etwa `groups`, `roles` oder `https://haben.example.de/groups`. Haben liest den Namen wörtlich und wertet keine Pfade oder Ausdrücke aus.
- **Adresse:** `BETTER_AUTH_URL` muss der öffentlichen Adresse im Browser entsprechen, einschließlich eines Ports.

Wo die Werte stehen:

| Plattform | Ort |
| --- | --- |
| Docker Compose | `.env` neben `compose.yml`, nur für dich lesbar (`chmod 600 .env`) |
| Quadlets | `haben.env`, das Clientsecret als Podman-Secret `haben-oidc-client-secret` (die vorbereitete `Secret=`-Zeile in `haben-app.container` einkommentieren) |
| Coolify | Laufzeit-Umgebungsvariablen der Anwendung, das Clientsecret als „Secret“ markieren, dann neu deployen |

Verbindung zum Anbieter:

- Haben lädt `${OIDC_ISSUER}/.well-known/openid-configuration`; der dort genannte Issuer muss exakt dem konfigurierten Wert entsprechen. UserInfo wird verwendet, wenn der Anbieter einen entsprechenden Endpunkt nennt.
- Anbieter und Haben laufen über HTTPS; HTTP ist nur auf Loopback außerhalb des Betriebs erlaubt.
- Hat der Anbieter ein Zertifikat einer eigenen CA, deren Datei über `NODE_EXTRA_CA_CERTS` in den Haben-Container geben.
- Die feste Callback-Adresse lautet:

    ```text
    https://haben.example.de/api/auth/callback/oidc
    ```

## Scopes und andere Anbieter

- `OIDC_SCOPES` legt durch Leerzeichen getrennte Scopes genau fest und muss `openid` enthalten. Ohne Angabe fragt Haben `openid profile email` an und ergänzt `groups` nur, wenn Discovery diesen Scope ausdrücklich unterstützt.
- Gruppen werden bevorzugt aus UserInfo gelesen, sonst aus dem geprüften ID-Token.
- Die E-Mail muss die Form `name@domain` haben.

Alle Anbieter verwenden einen vertraulichen Client, Code-Flow, PKCE S256, `client_secret_basic` und die exakte Haben-Callback-Adresse.

| Anbieter | Einstellungen |
| --- | --- |
| Pocket ID | Beide Benutzergruppen zuordnen, Scopes `openid profile email groups`, Claim `groups`. [Clientbeispiele](https://pocket-id.org/docs/client-examples) |
| Authentik | Asymmetrischen **Signing Key** auswählen, etwa RS256. Ohne Key verwendet Authentik HS256; das unterstützt Haben nicht. Scope-Mapping muss `groups` als Array liefern. Issuer exakt aus Discovery übernehmen, typischerweise `https://auth.example.de/application/o/haben/` einschließlich Schrägstrich. [Providerdoku](https://docs.goauthentik.io/add-secure-apps/providers/oauth2/) |
| Keycloak | Issuer `https://auth.example.de/realms/<realm>`, Client-Authentifizierung, Standard Flow und PKCE S256. `OIDC_SCOPES=openid profile email` und Group-Membership-Mapper mit Claim `groups` in UserInfo oder ID-Token. Bei **Full group path** Werte wie `/haben-inhaber` konfigurieren. [Client Scopes und Mapper](https://www.keycloak.org/docs/latest/server_admin/#_client_scopes) |
| Microsoft Entra ID | Optionalen Claim `email` einrichten. Bei [mehr als 200 Gruppen](https://learn.microsoft.com/de-de/entra/identity-platform/id-token-claims-reference#groups-overage-claim) fehlt `groups` im ID-Token. Alternativ in der App-Registrierung [App-Rollen anlegen](https://learn.microsoft.com/de-de/entra/identity-platform/howto-add-app-roles-in-apps) und unter **Unternehmensanwendungen** den Benutzern jeweils eine der beiden Haben-Rollen zuweisen. `OIDC_GROUPS_CLAIM=roles` setzen und für `OIDC_GROUP_INHABER` und `OIDC_GROUP_STEUERBERATUNG` jeweils den **Wert** der Rolle eintragen. |

??? info "Nicht unterstützt"

    - reines OAuth 2.0 ohne OIDC-Discovery und SAML,
    - Clients ohne Secret oder mit anderer Authentifizierung als `client_secret_basic`,
    - signierte UserInfo-Antworten (`application/jwt`),
    - Gruppen in anderer Form als einem Array aus Zeichenketten auf oberster Ebene: Verschachtelte Claims wie `realm_access.roles` und die Rollen-Claims von Zitadel brauchen einen Mapper oder eine Action, die einen flachen Claim liefert.

> [!TIP]
> Scheitert eine Anmeldung, steht die Ursache mit dem Präfix `SSO:` oder `Better Auth:` im Server-Log, etwa `SSO: Token-Endpunkt antwortete 401, invalid_client`, ohne Codes, Tokens oder Claims.

## Authelia konfigurieren

Authelia muss bereits als OIDC-Anbieter eingerichtet sein (Signaturschlüssel, HMAC-Secret und die übrige Pflichtkonfiguration). Für Haben diese Gruppen anlegen, Benutzer jeweils **genau einer** davon zuordnen und diesen vertraulichen Client ergänzen:

```yaml
authentication_backend:
  # Gruppen bei jeder Anfrage neu lesen, damit erneute OIDC-Durchläufe aktuelle Gruppen liefern
  refresh_interval: always

identity_providers:
  oidc:
    # Übrige Pflichtkonfiguration des OIDC-Anbieters bleibt erforderlich.
    clients:
      - client_id: haben
        client_name: Haben
        client_secret: '<HASH-DES-CLIENTSECRETS>'
        public: false
        authorization_policy: two_factor
        require_pkce: true
        pkce_challenge_method: S256
        redirect_uris:
          - https://haben.example.de/api/auth/callback/oidc
        scopes:
          - openid
          - profile
          - email
          - groups
        response_types:
          - code
        grant_types:
          - authorization_code
        token_endpoint_auth_method: client_secret_basic
```

Mit der Dateibackend-Variante (`authentication_backend.file`) stehen die Gruppen in der Benutzerdatei:

```yaml
users:
  inhaberin:
    displayname: Inhaberin
    email: inhaberin@example.de
    password: '<HASH>'
    groups:
      - haben-inhaber
  kanzlei:
    displayname: Kanzlei Muster
    email: kanzlei@example.de
    password: '<HASH>'
    groups:
      - haben-steuerberatung
```

- **Clientsecret:** in Haben das **ursprüngliche Clientsecret**, in Authelia dessen **Hash** (`authelia crypto hash generate pbkdf2`, das Secret interaktiv eingeben).
- **UserInfo:** Authelia liefert Gruppen und E-Mail über den UserInfo-Endpunkt, nicht im ID-Token ([Authelia: Claims](https://www.authelia.com/integration/openid-connect/openid-connect-1.0-claims/)); Haben fragt ihn nach jedem geprüften ID-Token ab und verlangt dort dasselbe Subject.
- **E-Mail:** Der Bestätigungsclaim vergibt keine Rechte.
- **Änderungen** an LDAP oder Benutzerdatei müssen Authelia erreichen (bei der Datei `watch: true` oder Neustart).

Siehe auch [Authelia: OIDC-Clients](https://www.authelia.com/configuration/identity-providers/openid-connect/clients/).

## Einrichten und anmelden

Bei einer **neuen Instanz** zeigt `/setup` nur **Mit Authelia einrichten**, ohne Einrichtungscode, Passwort oder Passkey. Die erste erfolgreiche Anmeldung eines Mitglieds der Inhaber-Gruppe richtet Haben für diesen Issuer ein. Mitglieder der anderen Gruppen können eine Instanz nicht erstmals einrichten.

Danach:

- **Neue Konten:** Jedes Konto mit genau einer passenden Gruppe entsteht automatisch bei der ersten Anmeldung, ohne Einladung. Mehrere Inhaber sind möglich.
- **Abgewiesen** wird, wer keiner oder mehr als einer Haben-Gruppe angehört oder einen fehlenden oder ungültigen Gruppen-Claim hat (erwartet ist ein Array aus Zeichenketten); andere Gruppen spielen für den Zugang keine Rolle (sie zählen nur für [Firma wechseln mit SSO](installation-instanzen.md#mit-sso-je-person)).
- **Rolle:** Bei **jeder** Anmeldung bestimmt Haben sie neu. Ändert sie sich (Beförderung oder Herabstufung), enden alle bisherigen Sitzungen dieses Kontos. Wird eine bekannte Identität wegen ihrer Gruppen abgewiesen, enden ihre SSO-Sitzungen ebenfalls.
- **Sperren:** Lokale Sperren gibt es im SSO-Modus nicht; den Zugang regelt die Gruppenzuordnung.

## Höchstens 15 Minuten alte Berechtigungen

Eine Haben-Sitzung trägt die beim Anmelden bestätigte Rolle 15 Minuten lang, unabhängig von der Laufzeit der Tokens des Anbieters und von Aktivität. Danach prüft Haben die Gruppen beim nächsten Seitenwechsel neu; bei bestehender Sitzung beim Anbieter geht das ohne Eingabe, und du bist wieder auf derselben Seite.

Läuft die Frist ab, während du in einem Formular arbeitest, öffnet Haben beim Speichern ein Fenster zur erneuten Anmeldung und schickt die Anfrage danach noch einmal ab. Scheitert das, bleiben deine Eingaben erhalten; prüfe dann, ob die Änderung schon gespeichert ist, bevor du sie erneut abschickst.

Das heißt auch:

- Eine Änderung der Gruppen wirkt spätestens nach 15 Minuten, bei der nächsten Anmeldung sofort.
- Abmelden oder Sperren in Authelia beendet eine laufende Haben-Sitzung **nicht sofort**; es gibt keine zentrale Abmeldung. Die Berechtigung läuft spätestens nach 15 Minuten aus.
- Fällt der Anbieter aus, sind keine neuen und keine erneuten Anmeldungen möglich; es gibt keinen lokalen Rückfall. Ist er beim Start von Haben noch nicht erreichbar, holt Haben die Discovery bei der nächsten Anmeldung nach; ein Neustart ist nicht nötig.
- Haben speichert keine Access-, Refresh- oder ID-Tokens und fragt Authelia nicht im Hintergrund ab.
- API-, MCP- und Kalender-Tokens werden bei erkanntem Entzug des Verantwortlichen deaktiviert ([Tokens nach Gruppenentzug](#tokens-nach-gruppenentzug)).

## Zugänge

**Einstellungen › Zugänge** ersetzt im SSO-Modus den Bereich **Sicherheit**. Er zeigt die Konten, die sich schon angemeldet haben, mit der zuletzt bestätigten Rolle und der letzten Anmeldung, und verweist für die Verwaltung auf Authelia.

- Er ist kein Abbild des Authelia-Verzeichnisses: Wer noch nie angemeldet war, erscheint nicht.
- Einladen, Sperren, Freigeben und Entfernen gibt es nicht, auch nicht über die Server-Schnittstelle.
- Alte Einladungslinks zeigen „Einladungen nicht verfügbar“; die Einladungen bleiben für einen späteren Standardbetrieb gespeichert.
- Alte Links auf `?bereich=sicherheit` führen nach **Zugänge**.

## Bestehende Instanz umstellen

> [!WARNING]
> Beim Wechsel einer bestehenden Instanz in den SSO-Modus oder zu einem anderen Issuer (etwa nach einem Domainwechsel) erhält die erste erfolgreiche Inhaber-Anmeldung sofort Zugriff auf die vorhandenen Daten. Kontrolliere Client, Issuer und Gruppen vor dem Umstellen.

- Gespeicherte lokale Zugangsdaten bleiben beim Wechsel erhalten, alle Sitzungen der bisherigen Betriebsart werden ungültig.
- Haben führt Konten **nicht** anhand gleicher E-Mail-Adressen zusammen: Meldet sich jemand mit der E-Mail eines bestehenden, nicht zugeordneten Kontos an, lehnt Haben ab und verweist auf die Übernahme durch den Betreiber.
- Unverknüpfte lokale Konten erhalten im SSO-Modus keinen Zugang, verhindern aber den Start nicht.

Damit das bestehende Konto (und damit seine Belege, sein Audit-Verlauf und seine Konto-ID) weiterverwendet wird, ordnet der Betreiber es **bei gestoppter Anwendung** ausdrücklich einer Identität zu. Die [Datenbanksperre der laufenden App](architektur-anmeldung.md#sperre-der-laufenden-app) schützt auch die Wiederherstellung des lokalen Inhabers. Das Subject (`sub`) anhand der Identitätsausgabe des Anbieters nachweisen ([Identitäten, Datenschutz und Betrieb](#identitäten-datenschutz-und-betrieb)). Die Konto-ID steht unter `id` in der Haben-Tabelle `"user"`.

```sh
docker compose stop app
# erst prüfen, nichts ändern
docker compose run --rm --entrypoint bun app apps/web/src/server/db/sso-uebernahme.ts --konto <Konto-ID> --subject <sub>
# dann ausdrücklich übernehmen
docker compose run --rm --entrypoint bun app apps/web/src/server/db/sso-uebernahme.ts --konto <Konto-ID> --subject <sub> --uebernehmen
docker compose start app
```

Die Übernahme:

- ordnet nur dem konfigurierten Issuer zu, verweigert ein schon vergebenes Subject und läuft nicht, solange Haben läuft;
- steht im Änderungsprotokoll (`sso_takeovers`) und vergibt **keine** Rolle: Die kommt bei der nächsten Anmeldung aus der Gruppe.

Bestehende exakte Issuer-/Subject-Zuordnungen melden weiterhin dasselbe Konto an; eine erneute Übernahme ist nicht erforderlich.

Führt der Anbieter dasselbe Konto mit einem **neuen Subject**, etwa weil es dort neu angelegt wurde, endet die Anmeldung mit dem Hinweis auf ein vorhandenes Konto. Dann bei gestoppter Anwendung `--ersetzen` angeben:

```sh
docker compose stop app
# erst prüfen, nichts ändern; die Ausgabe nennt das bisherige und das neue Subject
docker compose run --rm --entrypoint bun app apps/web/src/server/db/sso-uebernahme.ts --konto <Konto-ID> --subject <neues-sub> --ersetzen
# dann ausdrücklich ersetzen
docker compose run --rm --entrypoint bun app apps/web/src/server/db/sso-uebernahme.ts --konto <Konto-ID> --subject <neues-sub> --ersetzen --uebernehmen
docker compose start app
```

Die bisherige Identität dieses Issuers wird entfernt, ihre Sitzungen und die bestätigte Rolle enden, und `sso_takeovers` nennt das alte Subject. API-Tokens und Kalender-Abo gelten erst wieder nach der ersten Anmeldung mit dem neuen Subject.

> [!CAUTION]
> Vor dem Ersetzen belegen, dass das neue Subject dieselbe Person ist: Wer die Zuordnung bekommt, erhält das Konto mit allen Daten.

## Tokens nach Gruppenentzug

API/MCP-Tokens und das Kalender-Abo hängen an einem verantwortlichen Inhaber.

- **Deaktiviert:** Verliert er bei einer Anmeldung die Inhaberrolle, deaktiviert Haben seine Tokens. Im Standardmodus geschieht dasselbe, wenn ein anderer Inhaber ihn [sperrt oder entfernt](steuerberatung.md#sperren-und-entfernen).
- **Unbestätigt:** Ohne erneute Anmeldung erkennt Haben einen Gruppenentzug nicht. Deshalb gilt ein Token **höchstens 30 Tage** nach der letzten bestätigten Anmeldung seines Verantwortlichen; danach steht es auf „unbestätigt“, bis er sich wieder anmeldet. Dasselbe gilt nach einem Moduswechsel für Tokens eines Kontos ohne Identität in der neuen Betriebsart.
- **Reaktivieren:** Ein anderer berechtigter Inhaber kann deaktivierte oder unbestätigte Tokens **übernehmen und reaktivieren**; das bisherige Geheimnis bzw. der Kalender-Link bleibt dann gültig. Gibt es keinen anderen bestätigten Inhaber, darf der Verantwortliche seine eigenen reaktivieren. Beides geht nur in den ersten fünf Minuten nach der Anmeldung.
- Rückkehr in die Gruppe reaktiviert nichts automatisch, widerrufene oder abgelaufene Tokens bleiben unbrauchbar.

## Zurück zum Standardmodus

Auch rein per SSO eingerichtete Instanzen lassen sich ohne erreichbaren IdP auf lokale Anmeldung umstellen. Zuerst Backup erstellen und **alle Haben-Instanzen stoppen**. Dann ein vorhandenes Konto anhand seiner Konto-ID ausdrücklich als lokalen Inhaber vorbereiten:

```sh
docker compose stop app
# Nur prüfen, keine Änderungen:
docker compose run --rm --no-deps --entrypoint bun app apps/web/src/server/db/local-owner.ts --konto <Konto-ID>
# Ohne vorhandenen lokalen Zugang: Passwort über geschützten Eingabekanal übergeben.
docker compose run --rm --no-deps -T --entrypoint bun app apps/web/src/server/db/local-owner.ts --konto <Konto-ID> --uebernehmen --passwort-stdin < /geschuetzt/passwort
```

- **Passwort:** Die nur für dich lesbare Eingabedatei enthält ein Passwort mit mindestens 12 Zeichen. Kein Passwort in Kommandozeilenargumente, Shell-Historie oder Logs schreiben.
- **Vorhandener Zugang:** Sind Passwort oder Passkey vorhanden, reicht `--uebernehmen` ohne Passworteingabe; ein übergebenes Passwort ersetzt ein vorhandenes und schaltet **Nur mit Passkey anmelden** ab ([Kein Passkey geht mehr](installation-probleme.md#kein-passkey-geht-mehr)).
- **Grenzen:** Konten der Steuerberatung und für Angebote und Rechnungen werden nicht zum Inhaber. Gibt es schon einen lokalen Inhaber, bereitet das Werkzeug nur lokale Inhaber vor, auch gesperrte; wer bisher nur ein SSO-Konto hat, bekommt nach dem Wechsel eine [Einladung](steuerberatung.md#weitere-inhaber) und nimmt dafür eine andere E-Mail-Adresse, weil das SSO-Konto seine behält.
- **Weitere lokale Inhaber:** Nach dem Wechsel gilt wieder jedes lokale Konto mit seinem alten Passwort oder Passkey, auch wenn der Anbieter der Person die Gruppe entzogen hat. Das Werkzeug nennt die übrigen Inhaber; mit `--weitere-sperren` sperrt es sie samt Tokens und offenen Links. Wer bleibt, den gibst du danach unter **Zugänge** wieder [frei](steuerberatung.md#sperren-und-entfernen).
- **Was bleibt:** Das Werkzeug erhält Konto-ID, SSO-Zuordnungen und Buchhaltungsdaten, protokolliert die Vorbereitung und entwertet Sitzungen.

Danach `OIDC_ONLY=false` setzen und neu starten. Bis zum Moduswechsel bleibt lokale Anmeldung gesperrt; eine öffentliche Notanmeldung gibt es nicht.

Andere Plattformen:

- **Quadlets:** `systemctl --user stop haben-app`, dann einen einmaligen Container aus demselben Image mit Netz, Umgebungsdatei und Datenbank-Secret aus `haben-app.container` und Entrypoint `bun` starten, darin dieselben Befehle (auch `sso-uebernahme.ts`). Danach `haben.env` ändern und `systemctl --user start haben-app`.
- **Coolify:** die Anwendung stoppen und den Befehl auf dem Server als einmaligen Container aus demselben Image mit derselben Datenbankkonfiguration ausführen, nicht per Exec in die laufende Instanz. Danach die Variable ändern und neu starten. Passwörter nicht in Befehlsprotokolle kopieren.

Der Rückweg braucht nur `DATABASE_URL`, nicht den Anmeldedienst.

## Identitäten, Datenschutz und Betrieb

**Subject nachweisen:**

- Das Subject muss belegbar zum Haben-Client gehören, etwa aus `authelia storage user identifiers export --config /config/configuration.yml`. Bei Keycloak ist es ohne eigenen Mapper die ID des Benutzers in der Admin-Konsole.
- Bei paarweisen Subjects den zum Client beziehungsweise Sector passenden Eintrag verwenden; E-Mail und Benutzername sind kein Ersatz für `sub`.
- Eine erneute Übernahme derselben Zuordnung wird als bereits vorhanden abgewiesen, ein neues Subject braucht `--ersetzen`.
- Ein anderer Issuer, etwa nach einem Domainwechsel, benötigt neue ausdrückliche Zuordnungen je Konto.

**Gespeichert** werden Name und E-Mail beim ersten Login, Issuer und Subject, zuletzt bestätigte Rolle und Prüfzeitpunkt sowie IP und User-Agent der Sitzung. Vollständige Claims und Provider-Tokens werden nicht dauerhaft gespeichert.

**Betrieb:**

- Uhren per NTP synchronisieren: Die Tokenprüfung bietet keine zusätzliche Ablauf-Toleranz.
- Backup und Restore müssen Datenbank, Secrets und denselben Issuer zusammen erhalten; abweichende Issuer benötigen eine bewusste Übernahme.
