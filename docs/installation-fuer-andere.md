---
title: "Haben für andere betreiben"
description: >-
  Haben für andere betreiben: eine Instanz nur zum Lesen und Exportieren schalten, was du als Betreiber
  regelst und alle Jahre exportieren.
---

# Sperren, betreiben, exportieren

## Nur lesen und exportieren

Vor einem Umzug oder bis zur Übergabe der Daten kannst du die Buchhaltung für Änderungen sperren. Setze `HABEN_READONLY=true` und erstelle den App-Container mit der geänderten Umgebung neu. Mit `HABEN_READONLY_HINWEIS` kannst du den Grund ergänzen. Nach der Anmeldung steht der Hinweis auf jeder Seite. `haben status --json` meldet dann `"readonly": true`.

Inhaber und Steuerberatung können im Rahmen ihrer Rechte weiter lesen, das Protokoll einsehen und das Jahresarchiv herunterladen. Richte DATEV vor der Sperre ein. Wenn der Stapel neue Personenkonten festschreiben müsste, ist dieser Export erst nach der Freigabe möglich.

Auch die API lässt nur Lesezugriffe zu. Der Zeitplan, die Belegauslesung und das Aufräumen pausieren. Anmeldung, Sitzungen, Zugriffsprotokolle und Sicherungen laufen weiter. Die Sperre gilt in der App. Sie verhindert weder Datenbankmigrationen noch Eingriffe des Betreibers.

Zum Freigeben entfernst du `HABEN_READONLY` oder setzt es auf `false` und erstellst den App-Container wieder neu.

## Für andere betreiben

Bis zur Datenübergabe kannst du den [Nur-Lese-Modus](#nur-lesen-und-exportieren) einschalten.

Betreibst du Haben für andere, etwa als gehostete Instanz für Kunden, übernimmst du Pflichten, die bei einer eigenen Instanz nicht anfallen. Diese Liste ist keine Rechtsberatung: Lass Vertrag, AGB und Auftragsverarbeitung von einer Anwältin oder einem Anwalt für IT- und Steuerrecht prüfen, bevor du anbietest.

- **Softwarehersteller nach der ERiC-Lizenz.** Mit deiner Hersteller-ID bist du für deine Kunden Hersteller im Sinne des ERiC-Lizenzvertrags (`lizenz.pdf` im ERiC-Paket): Du leistest den Support (§ 7), hältst die Mindestversion von ERiC ein (§ 5), und jeder Nutzer bestätigt vor der ersten Nutzung die Datenschutzhinweise der Finanzverwaltung (§ 5).

    Bei Verstößen kann das Landesamt die ID sperren (§ 9), dann sendet keine Instanz mit dieser ID mehr, auch deine eigene nicht. Hast du Haben verändert, brauchst du eine eigene ID (§ 4). Trag dich als Betreiber ein ([`HABEN_BETREIBER_*`](installation-konfiguration.md#umgebungsvariablen)); Impressum und Datenschutzerklärung schreibst du selbst, Haben verlinkt sie nur.
- **Kein Zugriff ins eigene Netz.** Mit [`HABEN_NUR_OEFFENTLICHE_ZIELE=true`](installation-konfiguration.md#umgebungsvariablen) erreichen die Adressen, die deine Kunden eintragen, nur öffentliche Ziele.
- **ERiC von dir.** Bindest du ERiC über `ERIC_HOME` ein, verweist Einstellungen › ELSTER deine Kunden auf dich statt auf die Variable, sobald `HABEN_BETREIBER_NAME` gesetzt ist.
- **E-Mail an den Inhaber.** Bei lokaler Anmeldung kannst du Prüfwert und Fristen schon vor dem ersten eigenen Mailzugang per [Systemversand](installation-konfiguration.md#systemversand) zustellen.
- **Auftragsverarbeiter nach DSGVO.** Wer Buchhaltungen für andere hostet, verarbeitet Namen, Anschriften, Bankverbindungen und Umsätze in deren Auftrag und braucht mit jedem Kunden einen Vertrag nach Art. 28 DSGVO mit den technischen und organisatorischen Maßnahmen (Art. 32 DSGVO). Dienste, die du dazuschaltest, etwa die [KI-Auslesung](installation-ki.md#ki-auslesung-anthropic) bei einem Cloud-Anbieter, sind dann deine Unterauftragsverarbeiter.
- **Jeder sendet mit seinem eigenen Zertifikat.** Haben übermittelt mit dem ELSTER-Zertifikat der Instanz. Sendest du für Kunden mit deinem eigenen, ist das Datenübermittlung im Auftrag nach [§ 87d AO](https://www.gesetze-im-internet.de/ao_1977/__87d.html) mit Pflichten zu Identifizierung, Aufbewahrung und Zustimmung ([Warum Lexware Office ohne dein Zertifikat sendet](einrichtung-elster.md#hersteller-id-wer-ist-hersteller)). Dafür ist Haben nicht gebaut.
- **Aufbewahrung und Datenzugriff.** Für die Bücher bleibt der Kunde verantwortlich, auch für den Zugriff des Finanzamts bei einer Außenprüfung (§ 147 Abs. 3 und 6 AO, siehe [Aufbewahrung](exporte-aufbewahrung.md#aufbewahrung)).

    Regle im Vertrag, wie er an seine Daten kommt, wenn er kündigt oder du den Dienst einstellst: mindestens das [Jahresarchiv](exporte-jahresarchiv.md#jahresexport) mit dem Änderungsprotokoll, rechtzeitig vor dem Löschen. Alle Jahre auf einmal schreibt [`haben export`](#alle-jahre-exportieren).
- **Du hast vollen Zugriff.** Die GoBD-Sperren schützen vor Versehen, nicht vor Absicht: Wer Server und Datenbank betreibt, kann sie abschalten ([Architektur › Entwurfsentscheidungen](architektur-entscheidungen.md#entwurfsentscheidungen)). Sag das deinen Kunden. Den Nachweis, dass nachträglich nichts verändert wurde, tragen der wöchentliche Prüfwert des Änderungsprotokolls an die Adresse des Kunden und seine eigenen Exporte.
- **Betrieb und Haftung.** Updates, Backups mit Test-Restore, Erneuerung von ERiC und Überwachung liegen bei dir. Fällt deine Instanz vor einer Frist aus, trifft der Verspätungszuschlag den Kunden. Leg im Vertrag fest, was du zusagst, und sag ihm, wie er im Notfall in Mein ELSTER abgibt ([Über Mein ELSTER](elster-mein-elster.md)).
- **Kein FinTS.** Mit PIN und TAN deiner Kunden ihre Konten abzurufen braucht eine Registrierung bei der BaFin. Schalte FinTS ab ([Kontoabruf über FinTS](installation-fints.md#kontoabruf-über-fints)).
- **Nur Software, keine Steuerberatung.** Bucht der Kunde selbst, stellst du nur Software und Server bereit. Buchst du für ihn, erstellst seine Voranmeldung oder berätst ihn, ist das Hilfeleistung in Steuersachen, die das Steuerberatungsgesetz nur bestimmten Personen erlaubt (§§ 2 bis 6 StBerG).

Eine offizielle Aussage der Finanzverwaltung zum Betrieb freier Software für andere gibt es nicht; wer es genau wissen will, fragt beim Bayerischen Landesamt für Steuern nach.

### Alle Jahre exportieren

`haben export` schreibt für jedes Jahr mit Daten das [Jahresarchiv](exporte-jahresarchiv.md#jahresexport) in einen Ordner auf dem Server, mit demselben Inhalt wie der Download, dazu `PRUEFSUMMEN.txt`. Es sind dieselben Jahre, die auch der Download zur Auswahl stellt. Der Befehl liest nur und hinterlässt keinen Eintrag im Änderungsprotokoll.

> [!WARNING]
> Die Archive enthalten die ganze Buchhaltung **unverschlüsselt**, auch wenn die Belegdateien verschlüsselt liegen. Lesen darf sie nur ihr Besitzer. Gib sie nur verschlüsselt weiter und lösche sie danach vom Server.

Der Container der App ist schreibgeschützt. Deshalb läuft der Befehl in einem eigenen Container mit eingehängtem Ordner. Die App darf dabei laufen; vor einer Übergabe hältst du sie an, damit alle Jahre denselben Stand haben: `docker compose stop app` bzw. `systemctl --user stop haben-app`. Danach startest du sie mit `docker compose start app` bzw. `systemctl --user start haben-app` wieder.

> [!CAUTION]
> Als Ziel taugt nur ein Ordner, den du mit `-v` einhängst, hier `/export`. In einen anderen beschreibbaren Ordner wie `/tmp` schreibt der Befehl auch und meldet „Fertig“, mit `--rm` sind die Archive danach aber zusammen mit dem Container weg. Sieh vor dem Löschen einer Instanz nach, ob die Dateien auf dem Server liegen.

**Compose:** Der Ordner muss dem Benutzer mit der ID 1000 gehören. Hast du eine andere ID (`id -u`), führst du nach der ersten Zeile `sudo chown 1000 export` aus und am Ende `sudo chown -R "$(id -u)" export`.

```bash
mkdir -m 700 export
docker compose run --rm -v "$PWD/export:/export" --entrypoint haben app export /export
```

**Quadlets:** `podman unshare` gibt den Ordner dem Benutzer im Container und danach dir zurück. Die drei Secrets im Aufruf braucht der Befehl immer, weitere nur in diesen Fällen:

- Liegen die [Belegdateien verschlüsselt](installation-konfiguration.md#belegdateien-verschlüsseln), kommt `--secret haben-storage-key,type=env,target=STORAGE_ENCRYPTION_KEY` dazu. Fehlt der Schlüssel oder ist es ein anderer, bricht der Befehl ab, bevor er etwas schreibt.
- Mit Single Sign-on (`OIDC_ONLY=true`) kommt `--secret haben-oidc-client-secret,type=env,target=OIDC_CLIENT_SECRET` dazu.

Lass die Zeile mit `haben-belege` nicht weg, sonst fehlen in den Archiven alle Belegdateien.

```bash
mkdir -m 700 export && podman unshare chown 1000:1000 export
podman run --rm --network haben --env-file ~/.config/haben/haben.env \
  --secret haben-database-url,type=env,target=DATABASE_URL \
  --secret haben-auth-secret,type=env,target=BETTER_AUTH_SECRET \
  --secret haben-encryption-key,type=env,target=HABEN_ENCRYPTION_KEY \
  -v haben-belege:/var/lib/haben/belege -v "$PWD/export:/export:Z" \
  --entrypoint haben docker.io/tristanteu/haben:latest export /export
podman unshare chown -R 0:0 export
```

- **Einzelne Jahre:** `--jahr 2025` hinter dem Ordner, auch mehrfach (`--jahr 2025 --jahr 2026`).
- **Jahre vor 2000 oder nach 2100:** Meist steckt ein Tippfehler in einem Datum. Der Befehl schreibt sie nicht von selbst, nennt sie auf stderr und endet mit 1. Mit `--jahr 0202` bekommst du das Archiv trotzdem, in einem eigenen Ordner; nur für das Jahr 9999 geht es nicht.

    Hast du eine Anlage von vor 2000 ohne Übernahmestand erfasst, steht sie auch in den Jahren danach bis 1999; hol dir diese ebenso.
- **Nichts wird überschrieben:** Liegt im Ordner schon ein Archiv vom selben Tag oder eine `PRUEFSUMMEN.txt`, bricht der Befehl vorher ab. Nimm für jeden Lauf einen leeren Ordner.
- **Nach einem harten Abbruch,** etwa bei Stromausfall oder `docker kill`, kann eine unfertige `….zip.teil` liegen bleiben. Du kannst sie löschen. Nach Strg+C räumt der Befehl sie selbst weg; fertige Archive bleiben, nur `PRUEFSUMMEN.txt` fehlt.
- **Fehlende Dateien:** Lässt sich ein Beleg nicht lesen, entsteht das Archiv trotzdem. Der Befehl nennt die Datei auf stderr, und im Archiv steht sie in `FEHLER.txt`. Der Exit-Code bleibt 0. Ein Skript prüft deshalb zusätzlich jedes ZIP: `unzip -l <Datei>.zip FEHLER.txt` endet mit 0, wenn etwas fehlt.
- **Exit-Code:** 0 heißt, alle Archive sind geschrieben. 1 heißt, der Lauf ist abgebrochen oder ein Jahr fehlt, etwa weil es über 4 GB groß ist oder vor 2000 liegt; die übrigen Jahre sind dann trotzdem da. 2 ist ein falscher Aufruf.
- **Prüfen:** `sha256sum -c PRUEFSUMMEN.txt` im Ordner vergleicht die ZIP-Dateien. Für die Dateien in einem ZIP liegt dort `pruefsummen.sha256` ([Prüfsummen prüfen](exporte-aufbewahrung.md#prüfsummen-prüfen)).
- **Prüfwert:** Den Prüfwert des Änderungsprotokolls beim Export enthält jedes Archiv unter `protokoll/pruefwert.txt`.
