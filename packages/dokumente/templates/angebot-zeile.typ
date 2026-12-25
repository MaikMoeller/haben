// Angebot (#358): Optionale und alternative Positionen zählen nicht zur Angebotssumme. Ihre Zellen stehen in der Farbe der
// Beschriftungen und kursiv, eine Alternative eingerückt unter ihrer Hauptposition, unter dem Betrag der Hinweis. Ohne
// `kind` (jede Rechnung, jede reguläre Position) bleibt die Zeile, wie sie ist.
// zeile: Zellen der Position; beschreibung: Index der Zelle mit der Bezeichnung; betrag: Index der Zelle mit dem Betrag,
// none ohne Preise (Lieferschein)
#let angebots-zeile(l, zeile, farbe, hinweis, beschreibung: 1, betrag: auto) = {
  let art = l.at("kind", default: none)
  if art == none { return zeile }
  let letzte = if betrag == auto { zeile.len() - 1 } else { betrag }
  zeile.enumerate().map(((i, zelle)) => {
    let gedaempft = text(fill: farbe, emph(zelle))
    if i == beschreibung and art == "alternative" { pad(left: 3mm, gedaempft) }
    else if i == letzte and hinweis != none { stack(spacing: 1mm, gedaempft, text(size: 0.8em, fill: farbe, hinweis)) }
    else { gedaempft }
  })
}

// Zahlungsplan (Angebot, Auftragsbestätigung): „Fällig bei“ bekommt den Platz, den die anderen Spalten lassen. Passt dort das
// längste Wort nicht mehr hinein, etwa neben eigenen Rändern (#665), teilen sich Zahlung und Fälligkeit den Rest, und der
// Betrag in Klammern steht unter dem ersten.
// kopf: Schrift der Spaltenköpfe; zelle: setzt Text mit Umbruch in langen Wörtern; tabelle: table oder satz-tabelle;
// innen: Innenabstände aller Spalten zusammen
#let plan-tabelle(plan, kopf, zelle, tabelle, innen: 8 * 1.6mm, ..args) = layout(platz => {
  let spalten = ("label", "due", "share", "amount")
  let breite(feld) = calc.max(measure(kopf(plan.columns.at(feld))).width, ..plan.rows.map(r => measure(r.at(feld)).width))
  let rest = platz.width - innen - breite("label") - breite("share") - breite("amount")
  // Ein Wort darf in den Innenabstand rechts und neben einen kürzeren Anteil ragen, der Abstand links vor dem Anteil bleibt
  let platz-da(due, share) = calc.max(..due.map(w => measure(w).width)) <= rest + 1.6mm + breite("share") - measure(share).width
  let passt = (
    platz-da(plan.columns.due.split(" ").map(kopf), kopf(plan.columns.share)) and plan.rows.all(r => platz-da(r.due.split(" "), r.share))
  )
  let zeile(r) = if passt { spalten.map(feld => r.at(feld)) } else {
    (zelle(r.label), zelle(r.due), r.share, r.amount.split(" (").join(linebreak() + "("))
  }
  tabelle(
    columns: if passt { (auto, 1fr, auto, auto) } else { (1fr, 1fr, auto, auto) },
    align: (left, left, right, right),
    inset: (x: 1.6mm, y: 1.8mm),
    ..args,
    table.header(..spalten.map(feld => kopf(plan.columns.at(feld)))),
    ..plan.rows.map(zeile).flatten(),
  )
})
