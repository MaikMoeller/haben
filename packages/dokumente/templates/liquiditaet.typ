// Liquiditätsvorschau und Rückblick als Export (#2539), quer auf A4: Kopf, Kennzahlen, die Tabellen der Seite und am Ende
// die Hinweise. Alle Texte und Beträge kommen fertig formatiert als JSON über sys.inputs.data, hier wird nichts berechnet.
// Eine Zelle kann ein Array von Zeilen sein, etwa der Stichtag unter der Woche.

#let d = json(bytes(sys.inputs.data))
#import "barrierefreiheit.typ": titel-h1
#import "footer-format.typ": zellentext

#let ink = rgb(d.palette.ink)
#let muted = rgb(d.palette.muted)
#let rule = rgb(d.palette.rule)

#let semibold(body) = text(font: "IBM Plex Sans SmBld", body)
// Eine Zelle ist ein Text oder ein Array von Zeilen
#let zelle(wert) = if type(wert) == array { wert.join([#linebreak()]) } else { wert }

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

// Überschriften der Stufe 2 im Schnitt der Vorlage statt der Größen von Typst
#show heading.where(level: 2): it => block(above: 1.2em, below: 0.8em, semibold(text(size: 1.5em, it.body)))

// Titel und Untertitel stehen in einer Zeile und sind zusammen die Überschrift
#titel-h1[#semibold(text(size: 1.75em, d.title))
#h(3mm)
#text(fill: muted, d.untertitel)]

#v(1mm)
#table(
  columns: (auto, 1fr, auto, 1fr),
  stroke: (x, y) => (bottom: 0.4pt + rule),
  inset: (x: 0.6em, y: 0.5em),
  ..d.kopf.map(k => (text(fill: muted, k.label), zellentext(k.wert))).flatten(),
  ..if calc.odd(d.kopf.len()) { ([], []) } else { () },
)

#if d.kennzahlen.len() > 0 [
  #v(2mm)
  #grid(
    columns: (1fr,) * d.kennzahlen.len(),
    gutter: 3mm,
    ..d.kennzahlen.map(k => block(stroke: 0.4pt + rule, inset: 2mm, radius: 1mm, width: 100%)[
      #text(fill: muted, k.label) \
      #semibold(text(size: 1.4em, k.wert))
      \ #text(size: 0.9em, fill: muted, k.detail)
      #if k.szenario != none [ \ #text(fill: muted, [Im Szenario ])#semibold(k.szenario.wert) #text(fill: muted, k.szenario.detail)]
    ])
  )
]

#for abschnitt in d.abschnitte [
  #v(3mm)
  #heading(level: 2, outlined: false, abschnitt.titel)
  #for absatz in abschnitt.texte [#block(absatz)]
  #if abschnitt.tabelle != none [
    #let t = abschnitt.tabelle
    #let n = t.spalten.len()
    #table(
      columns: range(n).map(i => if i == t.breit { 1fr } else { auto }),
      // Oben: Steht unter der Bezeichnung noch ein Zusatz, bleiben die Beträge auf ihrer Höhe
      align: (x, y) => if x >= t.rechtsAb { right + top } else { left + top },
      stroke: (x, y) => {
        if y == 0 { (bottom: 0.6pt + ink) }
        else if t.fuss != none and y == t.zeilen.len() + 1 { (top: 0.6pt + ink, bottom: 0.4pt + rule) }
        else { (bottom: 0.4pt + rule) }
      },
      inset: (x: 0.7em, y: 0.42em),
      // Die breite Spalte trägt freie Texte; zellentext bricht dort auch ein Wort ohne Leerzeichen um
      table.header(..t.spalten.map(s => text(fill: muted, s))),
      ..t.zeilen.map(z => z.zellen.enumerate().map(((i, w)) => if i == t.breit and type(w) == str { zellentext(w) } else { zelle(w) })).flatten(),
      ..if t.fuss != none { t.fuss.map(w => semibold(zelle(w))) } else { () },
    )
  ]
]

#if d.hinweise.len() > 0 [
  #heading(level: 2, outlined: false, "Hinweise")
  #for h in d.hinweise [
    #block(fill: rgb(d.palette.rule).lighten(70%), inset: (x: 0.7em, y: 0.5em), radius: 1mm, width: 100%, above: 0.5em, below: 0.5em, h)
  ]
]
