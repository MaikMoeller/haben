// BWA (#1635) quer auf A4: Kopf, Kennzahlen, die Tabelle der Seite, ab einer neuen Seite der Kontennachweis und am Ende die
// Hinweise. Alle Texte und Beträge kommen fertig formatiert als JSON über sys.inputs.data, hier wird nichts berechnet.

#let d = json(bytes(sys.inputs.data))
#import "barrierefreiheit.typ": titel-h1
#import "footer-format.typ": zellentext

#let ink = rgb(d.palette.ink)
#let muted = rgb(d.palette.muted)
#let rule = rgb(d.palette.rule)

#let semibold(body) = text(font: "IBM Plex Sans SmBld", body)

#set document(title: d.docTitle, author: d.author)
#set text(font: "IBM Plex Sans", size: 8pt, fill: ink, lang: "de", region: "de", number-type: "lining", number-width: "tabular")
#set par(leading: 0.5em, spacing: 0.8em)
#set page(
  paper: "a4",
  flipped: true,
  margin: (top: 15mm, bottom: 15mm, left: 15mm, right: 15mm),
  footer: context {
    set text(size: 0.85em, fill: muted)
    grid(
      columns: (1fr, auto),
      [#d.erstellt · #d.title],
      [Seite #counter(page).display() von #counter(page).final().first()],
    )
  },
)

// Überschriften der Stufe 2 und 3 (Kontennachweis, Hinweise, je Zeile) im Schnitt der Vorlage statt der Größen von Typst
#show heading.where(level: 2): it => block(above: 1.2em, below: 0.8em, semibold(text(size: 1.5em, it.body)))
#show heading.where(level: 3): it => block(above: 1.4em, below: 0.6em, semibold(it.body))

// Titel und Untertitel stehen in einer Zeile und sind zusammen die Überschrift
#titel-h1[#semibold(text(size: 1.75em, d.title))
#h(3mm)
#text(fill: muted, d.untertitel)]

#v(1mm)
#table(
  columns: (auto, 1fr, auto, 1fr),
  stroke: (x, y) => (bottom: 0.4pt + rule),
  inset: (x: 0.6em, y: 0.5em),
  ..d.kopf.map(k => (text(fill: muted, k.label), k.wert)).flatten(),
  ..if calc.odd(d.kopf.len()) { ([], []) } else { () },
)

#v(2mm)
#grid(
  columns: (1fr,) * d.kennzahlen.len(),
  gutter: 3mm,
  ..d.kennzahlen.map(k => block(stroke: 0.4pt + rule, inset: 2mm, radius: 1mm, width: 100%)[
    #text(fill: muted, k.label) \
    #semibold(text(size: 1.4em, k.wert))
    #if k.vergleich != none [ \ #text(fill: muted, k.vergleich)]
    \ #text(size: 0.9em, fill: muted, k.erklaerung)
  ])
)

#v(3mm)
#let n = d.spalten.len()
// Nur die neue mehrzeilige Richtungsauskunft beginnt mit allen Zellen auf der ersten Textzeile; alles übrige bleibt bottom.
#let richtungsspalte = d.spalten.position(s => s == "Zum Plan")
#let mitRichtungsauskunft(y) = richtungsspalte != none and y > 0 and d.zeilen.at(y - 1).zellen.at(richtungsspalte).contains("\n")
#table(
  columns: (1fr,) + (auto,) * (n - 1),
  align: (x, y) => {
    let vertikal = if mitRichtungsauskunft(y) { top } else { bottom }
    if x == 0 { left + vertikal } else { right + vertikal }
  },
  stroke: (x, y) => if y == 0 { (bottom: 0.6pt + ink) } else if y > 0 and d.zeilen.at(y - 1).art != "zeile" { (top: 0.6pt + ink, bottom: 0.4pt + rule) } else { (bottom: 0.4pt + rule) },
  inset: (x: 0.7em, y: 0.42em),
  table.header(..d.spalten.map(s => text(fill: muted, s))),
  ..d.zeilen.map(z => z.zellen.map(c => if z.art == "zeile" { c } else { semibold(c) })).flatten(),
)

#if d.planHerkunft.len() > 0 {
  v(3mm)
  heading(level: 2, outlined: false, "Planherkunft")
  // Nur die Bezeichnung ist frei vom Nutzer; zellentext bricht auch ein Wort ohne Leerzeichen in der tatsächlichen Zellbreite.
  table(
    columns: (1fr, 1fr, 1fr, auto),
    align: (x, y) => if x == 3 { right + bottom } else { left + bottom },
    stroke: (x, y) => if y == 0 { (bottom: 0.6pt + ink) } else { (bottom: 0.4pt + rule) },
    inset: (x: 0.7em, y: 0.42em),
    table.header("Zeile", "Herkunft", "Bezeichnung", "Plan (EUR)"),
    ..d.planHerkunft.map(h => (h.zeile, h.herkunft, zellentext(h.bezeichnung), h.betrag)).flatten(),
  )
}

#pagebreak()
#heading(level: 2, outlined: false, d.nachweisTitel)
#if d.nachweisLeer != none { text(fill: muted, d.nachweisLeer) }
#for z in d.nachweis [
  #heading(level: 3, outlined: false)[#z.label #h(1fr) #z.summe]
  #table(
    // Feste Breiten: Konten und Beträge stehen über alle Zeilen der BWA untereinander
    columns: (6em, 1fr, 16em, 10em),
    align: (x, y) => if x == 3 { right + bottom } else { left + bottom },
    stroke: (x, y) => if y == 0 { (bottom: 0.6pt + ink) } else { (bottom: 0.4pt + rule) },
    inset: (x: 0.7em, y: 0.5em),
    table.header(..d.nachweisSpalten.map(s => text(fill: muted, s))),
    ..z.posten.flatten(),
  )
]

#heading(level: 2, outlined: false, "Hinweise")
#for e in d.erklaerung { block(text(fill: muted, e)) }
#for h in d.hinweise {
  block(fill: rgb(d.palette.rule).lighten(70%), inset: (x: 0.7em, y: 0.5em), radius: 1mm, width: 100%, above: 0.5em, below: 0.5em, h)
}
