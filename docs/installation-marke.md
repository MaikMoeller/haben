---
title: "Eigene Marke und Links des Betreibers"
description: >-
  Einer Instanz eine eigene Marke geben: Name, Zeichen, Farben und Rundungen, dazu eigene Links des Betreibers
  in der Oberfläche.
---

# Eigene Marke

Für eine gehostete Instanz kannst du den Produktnamen in Tab, Navigation, Zugangsseiten und installierter App ersetzen. Das [Zeichen der Firma](einrichtung-firmendaten.md#zeichen-in-der-navigation), die Betreiberangaben, die Version und „Quellcode (AGPL)“ bleiben erhalten.

Lege neben `compose.yml` das Verzeichnis `betreiber` an. Trage `HABEN_BETREIBER_DIR=/etc/haben/betreiber` in die `.env` ein und ergänze in `compose.override.yml` den Lesezugriff für die App.

```yaml
services:
  app:
    volumes:
      - ./betreiber:/etc/haben/betreiber:ro
```

Beispiel für `betreiber/betreiber.toml` mit bis zu 80 Zeichen im Feld `name` und einer festen Basisfarbe.

```toml
[brand]
name = "Studio Nord"

[appearance]
theme = "graphit"  # wald, ozean, pflaume oder graphit
mode = "system"    # light, dark oder system
theme_color = "#0a0a0c"       # Browserleiste der installierten App, nur mit betreiber.css
background_color = "#f4f5f2"  # Startfläche der installierten App, nur mit betreiber.css
```

| Datei | Verwendung |
| --- | --- |
| `betreiber.css` | [Farben und Rundungen](#farben-und-rundungen) für die ganze Instanz |
| `logo-on-dark.svg` | Schriftzug auf der dunklen Navigation, den dunklen Zugangsseiten und der Kopfzeile am Handy bis 860 px |
| `logo-on-light.svg` | Schriftzug auf hellen Zugangsseiten |
| `symbol.svg` | Quadratisches Symbol für Browser-Tab, installierte App, eingeklappte Navigation und Kopfzeile am Handy |
| `icon-512.png`, `icon-maskable-512.png` | Installierte App und Apple-Symbol, je 512 × 512 Pixel. Beim maskierbaren Symbol bleibt das Motiv in der Mitte. Ohne eigene PNG-Datei bleibt das Apple-Symbol von Haben |
| `font.woff2` | Schrift für Fließtext und Beträge. Wähle eine mit gleich breiten Tabellenziffern (`tnum`) |

Alle Felder und Dateien sind optional. Fehlt ein Schriftzug, erscheint der Produktname. Sobald du ein App-Symbol als SVG oder PNG hinterlegst, enthält das Manifest nur die eigenen Symbole. `theme_color` und `background_color` (Hex-Farbe `#RRGGBB`) setzen die Farben der installierten App im Manifest; sie brauchen `betreiber.css`, sonst startet die App nicht.

Lege jede Datei direkt ins Verzeichnis, höchstens 1 MiB je Datei. Die Dateien für die Darstellung sind öffentlich, auch vor der Anmeldung. Trage keine Geheimnisse in die TOML-Datei ein.

Starte mit `docker compose up -d`. Bei Fehlern in der TOML-Datei und unbekannten Feldern startet die App nicht. Sie prüft bei SVG das XML und den Namensraum, bei PNG den Dateikopf, die Größe in Pixeln und die Endmarke, bei WOFF2 den Dateikopf.

Nach Änderungen an den Dateien genügt `docker compose restart app`. Geänderte Dateien bekommen eine neue Adresse, unveränderte bleiben im Browser-Cache.

## Farben und Rundungen

Mit `theme` legst du die Basis für alle fest. Dann entfällt die Farbwahl unter „Darstellung“. Ohne diese Vorgabe können alle ihre Farbe wählen, anfangs ist es Wald. Mit `mode` unter `[appearance]` gibst du Hell (`light`), Dunkel (`dark`) oder System (`system`) bis zur ersten eigenen Wahl vor. „System“ folgt dem Gerät und ist der Standard. Eine gespeicherte Wahl hat Vorrang.

Lege `betreiber.css` neben `betreiber.toml` ab. Die Datei folgt im Seitenkopf auf die Stile von Haben. Eine Rundung unter `:root` gilt in beiden Modi. Setze Farben getrennt für helle und dunkle Flächen. Fehlende Werte kommen aus dem gewählten Theme oder folgen deinem Akzent. Die Navigation bleibt in beiden Modi dunkel. Die Browserleiste übernimmt ihre Farbe aus `--nav-background-color`.

```css
:root {
  --sheet-radius: 14px;
}
:root[data-mode="light"] {
  --accent: #0b6e99;
  --accent-contrast: #ffffff;
}
:root[data-mode="dark"] {
  --accent: #5cc8f2;
  --accent-contrast: #0c0d10;
}
```

Die beiden Werte je Modus reichen: Haben mischt daraus den Hauptknopf beim Überfahren, die Akzentschrift und die getönten Flächen. Jeden dieser Töne kannst du auch selbst setzen. Nötig ist das, wenn der Akzent zum Modus nicht passt, sonst ist Schrift in seiner Farbe zu blass:

- **Heller Modus:** Weiße Schrift auf dem Akzent erreicht keine 5 zu 1, etwa bei Gelb, Orange oder Himmelblau. Setze `--accent-text` und `--link` dunkler.
- **Dunkler Modus:** Schrift in `#111113` auf dem Akzent erreicht keine 4,5 zu 1, etwa bei Dunkelrot oder Marineblau. Setze `--accent-text` heller und mit weißer Schrift auf dem Akzent auch `--accent-hover` dunkler. Das trifft auch einen dunklen Akzent, der nur unter `:root` steht, denn er gilt in beiden Modi.
- **Sehr heller Akzent im dunklen Modus:** Schrift in `#111113` erreicht darauf mehr als 11 zu 1, etwa bei Gelb, Limette oder Mint. Setze `--accent-surface` dunkler, darauf steht auch Schrift in `var(--text-subtle)`.
- **Graphit im dunklen Modus:** Die Anteile passen dort zum fast weißen Akzent des Themes. Mit einer eigenen Farbe wird der Hauptknopf beim Überfahren fast weiß, die Tönungen bleiben schwach. Setze bei Bedarf `--accent-hover`, `--accent-surface` und `--accent-surface-subtle`.

Du verantwortest Inhalt und Lesbarkeit. Prüfe [Text nach WCAG 2.2](https://www.w3.org/TR/WCAG22/#contrast-minimum) mit mindestens 4,5 zu 1 gegen seinen Hintergrund, große Schrift mit 3 zu 1. Für [erkennbare Bedienelemente und Zustände](https://www.w3.org/TR/WCAG22/#non-text-contrast) sind mindestens 3 zu 1 zur Nachbarfarbe nötig.

Prüfe auch die Schrift auf dem Akzent beim Überfahren und die Navigation in beiden Modi. Gruppennamen verwenden `--nav-text` mit 70 % Deckkraft auf `--nav-background-color`.

Haben prüft nur Größe und Lesbarkeit der Datei. Andere CSS-Regeln können mit jedem Update brechen. Fremde Adressen blockiert der Browser erst mit `HABEN_CSP=enforce`. In der Voreinstellung meldet er Verstöße nur.

Für diese Variablen gibt es Unterstützung. Umbenennungen stehen in den Versionshinweisen, alte Namen wirken nicht mehr. Verwendet deine Datei noch einen, nennt ihn das Log beim Start zusammen mit dem neuen.

| Einsatz | Zusammengehörige Variablen |
| --- | --- |
| Text auf Flächen | `--text`, `--text-subtle` auf `--background-color` und `--surface` |
| Linien und Tönung | `--border-color`, `--border-color-subtle`, `--border-color-strong`, `--surface-hover` |
| Rahmen von Feldern | `--control-border-color`, `--control-border-color-strong`, `--nav-control-border-color` |
| Akzent | `--accent-contrast` auf `--accent` und `--accent-hover`, `--accent-text` auf `--accent-surface` und `--accent-surface-subtle` |
| Links | `--link`, `--link-hover` (im hellen Modus ohne eigenen Wert ein dunklerer Ton des Links). Für Links im Inhalt und Knöpfe im Stil eines Links `--link-decoration-line` als `text-decoration-line` (ab Werk `underline`, mit `none` ohne Strich) und `--link-decoration-color` als Farbe des Strichs (ab Werk die Farbe der Schrift). Navigation, übrige Knöpfe, Zeilen und Kacheln bleiben ohne Strich, Links in Hinweis-Bannern bleiben in ihrer Textfarbe unterstrichen |
| Navigation | `--nav-accent`, `--nav-text` und `--nav-text-strong` auf `--nav-background-color` und `--nav-surface` |
| Maße der Navigation | `--nav-wordmark-height` für die Höhe des Schriftzugs `logo-on-dark.svg`, ab Werk 28 px, in der Kopfzeile am Handy höchstens 28 px. `--nav-width` für die Breite der ausgeklappten Navigation am Desktop, ab Werk 232 px, möglich sind 200 bis 280 px. Schmaler als ab Werk brechen lange Menüpunkte um und unten werden Name und Darstellung gekürzt, breiter bleibt weniger Platz für den Inhalt |
| Auswahl | `--surface-selected` als Fläche für Gewähltes, etwa eine markierte Zeile, das gewählte Konto oder den aktiven Bereich der Einstellungen. Darauf steht Text in `var(--text)`, `var(--text-subtle)` und `var(--accent-text)`, dazu Links, Geldeingänge und die Farben für Warnung, Hinweis und Fehler. Ab Werk ohne Wert: Dann gelten die Tönungen des Akzents. Aktive Filterknöpfe und der gewählte Tag oder Monat im Kalender folgen ihr nicht |
| In Ordnung | `--success` für den Punkt am Status, `--success-text` für Schrift, auch für Geldeingänge, auf `--success-surface`. Ab Werk ohne Wert: Dann gilt der Akzent. Setzt du nur die erste der drei, folgen Schrift und Fläche ihr. Dann gelten dieselben Grenzen wie beim Akzent: hell 5 zu 1 gegen Weiß, dunkel 4,5 zu 1 gegen `#111113`, sonst setze auch die zweite. Sinnvoll bei einer roten Marke, sonst sieht „Bezahlt“ wie ein Fehler aus |
| Warnung | `--warning-text`, `--warning`, `--warning-surface` |
| Hinweis | `--info`, `--info-border-color`, `--info-surface` |
| Fehler | `--danger`, `--danger-surface` |
| Ausgelesene Werte | `--extracted-border-color`, `--extracted-surface` |
| Fundstellen im Beleg | `--finding`, `--finding-text`, `--finding-surface` auf weißem Papier in beiden Modi. Schrift und Fläche folgen ohne eigenen Wert der ersten der drei, nicht dem Akzent |
| Blatt am Handy | `--sheet-radius` |
| Weitere Rundungen ab [#3280](https://github.com/Speicherstadt/haben/issues/3280) | `--card-radius` für Karten und Dialoge, `--control-radius` für Felder und Knöpfe, `--item-radius` für Einträge, `--small-radius` für Kästchen und kleine Zeichen |
| Filterknöpfe über Listen | `--chip-radius`, ab Werk 18 px |
| Höhe von Feldern und Knöpfen | `--control-height`, ab Werk 40 px, mit Touch 44 px. Ein eigener Wert gilt auch mit Touch |
| Seite | `--background-image` als Bild über der Farbe des Grunds, etwa ein Verlauf. Wie in `background` mit Lage, Größe und `fixed` je Ebene, ohne Farbe. Seitenkopf und Aktionsleiste zeigen es mit, nahtlos nur mit `fixed`. Safari auf iPhone und iPad behandelt `fixed` wie `scroll` |
| Karten | `--card-shadow` als Schatten, `--card-border-color` als Farbe des Rands der Karten und Kontokacheln, ab Werk `var(--border-color)`. Alles andere behält seine Linie, auch Dialoge, Vorschauen und die Kacheln der Layouts. Mit `transparent` bleibt der Rand unsichtbar, außer an einer gewählten Kontokachel und beim Überfahren einer Kachel der Übersicht. Im dunklen Modus trennt dann ohne eigenen Schatten nur noch die Fläche der Karte sie vom Grund |
| Schwebende Flächen | `--overlay-backdrop-filter` als `backdrop-filter` für Menüs, Auswahllisten, Blätter am Handy, Dialoge, Formatleiste, Hilfe-Blasen und den Tooltip der Diagramme, sichtbar nur mit durchscheinender Fläche. Das Blatt einer Position bleibt ohne Glas, sonst verrutschen seine Menüs. `--overlay-shadow` als Schatten für Menüs, Auswahllisten, Formatleiste, Hilfe-Blasen, Tooltips und Positionen beim Verschieben, auch in der Navigation. Ab Werk ohne Wert: Dann behält jede Fläche ihren eigenen. Blätter am Handy und die Vorschau werfen ihren Schatten nach oben oder zur Seite und behalten ihn |
| Fokus und Reiter | `--focus-ring-color` für den Fokusring, `--tab-indicator-color` für den aktiven Reiter und den aktuellen Schritt des Umzugs, beide ab Werk der Akzent. In der Navigation bleibt der Ring im Akzent der Navigation |

Für die Textauswahl gibt es keine Variable. Eine eigene Farbe setzt du mit `::selection` direkt in `betreiber.css`, ohne sie zeichnet der Browser die Auswahl. Eine Variable bräuchte ab Werk eine Regel für `::selection`, und sobald eine solche Regel greift, zeichnet WebKit die Auswahl nicht mehr selbst, auch mit `revert`. In Safari wäre sie dann unsichtbar.

## Links des Betreibers

Im [Betreiber-Verzeichnis](#eigene-marke) kannst du in `betreiber.toml` für jede Instanz Links vorgeben. Dafür brauchst du keine eigene Marke. Ergänze für jeden Link einen Abschnitt und starte die Instanz neu.

```toml
[[links]]
name = "Zurück zur Anwendung"
url = "https://app.example.de"
position = "before"
open = "same-tab"
mode = true

[[links]]
name = "Hilfe"
url = "https://hilfe.example.de"
```

- `position` setzt den Link vor die Navigation (`before`) oder dahinter (`after`, Vorgabe).
- `open` öffnet ihn im selben Tab (`same-tab`), in einem neuen Tab (`new-tab`, Vorgabe) oder im Rahmen neben der Navigation (`frame`).
- `mode = true` hängt den Modus an die Adresse, als `?modus=hell`, `?modus=dunkel` oder `?modus=system`: die Wahl im Browser, ohne Wahl deine Vorgabe unter `[appearance]`. Das geht nur mit `same-tab` und `new-tab`; Vorgabe ist `false`. Liest deine Anwendung den Parameter, zeigt sie denselben Modus wie Haben. Ohne `mode` gibt Haben nichts an fremde Adressen weiter.
- Haben nimmt denselben Parameter beim Aufruf an, auch auf der Anmeldeseite: `https://haben.example.de/?modus=dunkel` speichert „Dunkel“ als Wahl im Browser und entfernt den Parameter aus der Adresse. Leitet Haben zuerst weiter, etwa ohne Anmeldung zur Anmeldeseite, geht der Modus mit. Andere Werte als `hell`, `dunkel` und `system` ignoriert Haben. Lass den Rücklink am besten auf die Startseite zeigen.
- Für Name, Adresse und Rahmen gelten die Regeln für [eigene Seiten](eigene-seiten.md). Ein Link auf den Hostnamen von Haben mit anderem Port bleibt im Menü, ist aber gesperrt. Bei einem ungültigen Link bricht der Start ab. Die Meldung nennt die Datei, den Eintrag und den Grund. `links[2].url` meint die Adresse im zweiten Abschnitt `[[links]]`.

Alle Zugänge (Inhaber, Steuerberatung, Angebote und Rechnungen) sehen diese Links nach der Anmeldung. Trage nur Adressen ein, die alle kennen dürfen. Die Links bleiben beim Instanzwechsel auf der jeweiligen Instanz.
