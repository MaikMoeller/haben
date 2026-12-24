# easybank-Kreditkarte

`umsaetze.xlsx` ist erfunden und bildet den Aufbau der anonymisierten Beispieldatei aus
[#3864](https://github.com/Speicherstadt/haben/issues/3864) nach: Namen, IBAN, Kartennummer, Referenzen und Beträge sind
ersetzt, Metadaten gibt es nicht. Neu erzeugen:

```sh
cd packages/import
bun -e 'import {easybankDatei} from "./src/easybank-testdatei.ts"; await Bun.write("test-fixtures/easybank/umsaetze.xlsx", easybankDatei())'
```
