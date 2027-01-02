// Ein Wort, das nicht in die Spalte passt, bricht zuerst nach @, Punkt, / und - um (Teile); Typst bricht sonst nicht innerhalb
// eines Worts, es liefe in die Nachbarspalte. Nur ein Teil, der allein nicht passt, bekommt hinter jedem Zeichen eine
// Umbruchstelle (U+200B). Wörter, die passen, bleiben unverändert, damit Kopieren und Suchen im PDF sie finden.
#let trenner = ("@", ".", "/", "-")

// Breite von Zeichen in ihren tatsächlichen Schnitten, auch wenn nur ein Teil des Worts ausgezeichnet ist
#let schnitt-breite(zeichen, laeufe, run-style) = {
  let stuecke = ()
  for (z, run) in zeichen.zip(laeufe) {
    if stuecke.len() > 0 and stuecke.at(-1).run == run { stuecke.at(-1).text += z } else { stuecke.push((run: run, text: z)) }
  }
  if stuecke.len() == 0 { 0pt } else { measure(stuecke.map(s => run-style(s.run, text(s.text))).join()).width }
}

// Die Zeichen eines Worts in Teile, die jeweils mit einem Trenner enden (der letzte Teil endet mit dem Wort)
#let wortteile(zeichen) = {
  let teile = ((),)
  for z in zeichen {
    teile.at(-1).push(z)
    if z in trenner { teile.push(()) }
  }
  teile.filter(teil => teil.len() > 0)
}

// Je Zeichen des Worts: Umbruchstelle dahinter?
#let wortmarken(zeichen, laeufe, breite, run-style) = {
  let von(i) = calc.min(i, laeufe.len())
  if zeichen.len() == 0 or schnitt-breite(zeichen, laeufe, run-style) <= breite { return zeichen.map(_ => false) }
  let teile = wortteile(zeichen)
  let anfang = 0
  let marken = ()
  for (i, teil) in teile.enumerate() {
    let passt = schnitt-breite(teil, laeufe.slice(von(anfang), von(anfang + teil.len())), run-style) <= breite
    // Passt ein Teil, genügt die Stelle hinter seinem Trenner; der letzte Teil endet am Wortende
    marken += teil.enumerate().map(((j, _)) => if passt { i < teile.len() - 1 and j == teil.len() - 1 } else { true })
    anfang += teil.len()
  }
  marken
}

// Das breiteste Stück einer Zeile, das nicht umbrechen soll: ein Wort, mit `iban` auch eine IBAN samt „IBAN“ davor. Gemessen
// mit den echten Leerzeichen, ein geschütztes ist in manchen Schriften schmaler. Die Wortgrenzen halten eine BIC davor und den
// Banknamen dahinter heraus; die letzte kurze Gruppe endet auf eine Ziffer, „BIC“ gehört nicht dazu.
#let iban-muster-text = "(?:\\bIBAN:? )?\\b[A-Z]{2}\\d{2}(?: [0-9A-Z]{4}\\b)+(?: [0-9A-Z]{0,2}\\d\\b)?"
#let iban-muster = regex(iban-muster-text)
#let iban-mit-anhang = regex("[^ ]*(?:" + iban-muster-text + ")[^ ]*")
#let laengstes-stueck(laeufe, run-style, iban: false) = {
  // Ohne Läufe (die Leerzeile zwischen zwei Listenpunkten, #4637) gäbe `join` none statt eines leeren Texts
  let inhalt = laeufe.map(run => run.text).join("", default: "")
  let je-zeichen = laeufe.map(run => run.text.clusters().map(_ => run)).flatten()
  // Ein kombinierendes Zeichen hinter einem Leerzeichen gehört zu ihm, im einzelnen Wort zählt es für sich: darum begrenzt wie in
  // footer-wrap
  let von(i) = calc.min(i, je-zeichen.len())
  let breite(anfang, zeichen) = schnitt-breite(zeichen, je-zeichen.slice(von(anfang), von(anfang + zeichen.len())), run-style)
  let stelle = 0
  let laengstes = 0pt
  for wort in inhalt.split(" ") {
    let zeichen = wort.clusters()
    laengstes = calc.max(laengstes, breite(stelle, zeichen))
    stelle += zeichen.len() + 1
  }
  if iban {
    // Satzzeichen direkt an der IBAN brechen nicht ab und zählen darum mit
    for treffer in inhalt.matches(iban-mit-anhang) {
      laengstes = calc.max(laengstes, breite(inhalt.slice(0, treffer.start).clusters().len(), treffer.text.clusters()))
    }
  }
  laengstes
}

#let footer-wrap(runs, breite, run-style) = {
  // Passt jedes Wort, braucht es keine Umbruchstellen. Das spart viel Zeit, wenn der Fuß viele Breiten probiert (#1649).
  if laengstes-stueck(runs, run-style) <= breite { return runs.map(run => run-style(run, run.text)).join() }
  let je-zeichen = runs.map(run => run.text.clusters().map(_ => run)).flatten()
  let marken = ()
  let wortanfang = 0
  for wort in runs.map(run => run.text).join("").split(regex("\\r\\n|[ \\t\\r\\n]")) {
    let zeichen = wort.clusters()
    let laeufe = je-zeichen.slice(calc.min(wortanfang, je-zeichen.len()), calc.min(wortanfang + zeichen.len(), je-zeichen.len()))
    marken += wortmarken(zeichen, laeufe, breite, run-style)
    marken.push(false)
    wortanfang += zeichen.len() + 1
  }
  let stelle = 0
  for run in runs {
    let zeichen = run.text.clusters()
    let start = stelle
    let teile = ("",)
    for (i, z) in zeichen.enumerate() {
      teile.at(-1) += z
      if marken.at(start + i, default: false) { teile.push("") }
    }
    // Die Umbruchstelle hat auch im PDF keine Breite. In der Schriftgröße des Worts
    // kann sie sonst am Zeilenende den letzten Buchstaben über den Rand schieben.
    run-style(run, teile.join(text(size: 0pt, "\u{200B}")))
    stelle += zeichen.len()
  }
}

// Ein Fußtext ohne Auszeichnungen (die Zeilen aus d.footer, die Registerangaben), mit denselben Umbruchstellen
#let umbrechbar(inhalt, breite) = footer-wrap(((text: inhalt, bold: false, italic: false, underline: false),), breite, (run, body) => body)

// Im Gegensatz zur Fußzeile ergibt sich die Breite einer Positionszelle erst beim Satz der Tabelle.
#let zellentext(inhalt) = layout(platz => umbrechbar(inhalt, platz.width))

#let zeilenbreite(laeufe, run-style) = measure(laeufe.map(run => run-style(run, text(run.text))).join()).width

// Die Beschriftung bekommt höchstens die Hälfte der Spalte, außer die Werte brauchen ihre nicht
#let footer-layout-col(zeilen, breite, run-style) = {
  let normal(runs) = footer-wrap(runs, breite, run-style)
  let labels = zeilen.filter(zeile => "label" in zeile)
  if labels.len() == 0 {
    zeilen.map(zeile => normal(zeile.runs)).join(linebreak())
  } else {
    let abstand = (0.5em).to-absolute()
    // Ohne die kleine Zugabe gälte der breiteste Wert durch Rundung als zu breit und bekäme Umbruchstellen
    let wert = calc.max(..labels.map(zeile => zeilenbreite(zeile.runs, run-style))) + 0.01pt
    let label-breite = calc.min(
      calc.max((breite - abstand) / 2, breite - abstand - wert),
      calc.max(..labels.map(zeile => zeilenbreite(zeile.label, run-style))),
    )
    let wert-breite = breite - label-breite - abstand
    let zellen = zeilen.map(zeile => if "label" in zeile {
      (footer-wrap(zeile.label, label-breite, run-style), footer-wrap(zeile.runs, wert-breite, run-style))
    } else {
      (grid.cell(colspan: 2, if zeile.runs.all(run => run.text == "") { box(height: 0.7em) } else { normal(zeile.runs) }),)
    }).flatten()
    grid(columns: (label-breite, wert-breite), column-gutter: abstand, row-gutter: 0.45em, align: top + left, ..zellen)
  }
}

// Wie breit eine Fußspalte sein müsste (#1649): damit kein Wort getrennt wird, damit auch keine IBAN umbricht, damit keine Zeile
// umbricht. Der halbe Punkt fängt Rundung auf, sonst gälte ein genau passendes Wort als zu breit.
#let spaltenbedarf(zeilen, run-style) = {
  let breite(laeufe) = zeilenbreite(laeufe, run-style)
  let (buendig, frei) = (zeilen.filter(zeile => "label" in zeile), zeilen.filter(zeile => "label" not in zeile))
  let (labels, werte) = (buendig.map(zeile => zeile.label), buendig.map(zeile => zeile.runs))
  let groesstes(texte, messen) = calc.max(0pt, ..texte.map(messen))
  let (label, wert) = (groesstes(labels, breite), groesstes(werte, breite))
  let abstand = if buendig.len() > 0 { (0.5em).to-absolute() } else { 0pt }
  // Wie footer-layout-col teilt: Ein Stück passt, wenn die andere Seite ganz daneben steht oder die halbe Spalte dafür reicht. Eine
  // Beschriftung aus mehreren Wörtern zählt darum nur mit ihrem längsten Wort, sie darf umbrechen.
  let bedarf(messen) = {
    let (l, w) = (groesstes(labels, messen), groesstes(werte, messen))
    0.5pt + calc.max(groesstes(frei.map(zeile => zeile.runs), messen), abstand + calc.max(l + calc.min(l, wert), w + calc.min(w, label)))
  }
  (
    wort: bedarf(laeufe => laengstes-stueck(laeufe, run-style)),
    iban: bedarf(laeufe => laengstes-stueck(laeufe, run-style, iban: true)),
    zeile: bedarf(breite),
  )
}

// Verteilt `platz` auf Spalten: jede so breit wie die anderen, aber nicht unter ihrem Wert in `unten` und nicht über dem in `oben`.
// Die gemeinsame Breite steht fest, sobald die Summe aufgeht; gesucht wird sie durch Halbieren.
#let gleichmaessig(platz, unten, oben) = {
  let mit(breite) = unten.zip(oben).map(((u, o)) => calc.clamp(breite.pt(), u.pt(), o.pt()) * 1pt)
  let (klein, gross) = (0pt, platz)
  for _ in range(40) {
    let mitte = (klein + gross) / 2
    if mit(mitte).sum() <= platz { klein = mitte } else { gross = mitte }
  }
  mit(klein)
}

// Macht den Fuß so niedrig, wie der Platz es zulässt: Die höchste Spalte bekommt immer wieder gerade so viel Breite, dass sie eine
// Zeile niedriger wird. Reicht der Rest dafür nicht mehr, ist Schluss.
#let niedrigster-fuss(breiten, platz, hoehe) = {
  let hoehen = breiten.enumerate().map(((i, breite)) => hoehe(i, breite))
  while true {
    let i = hoehen.position(h => h == calc.max(..hoehen))
    let niedriger(breite) = hoehe(i, breite) < hoehen.at(i) - 0.1pt
    let (klein, gross) = (breiten.at(i), breiten.at(i) + platz - breiten.sum())
    if not niedriger(gross) { return (breiten: breiten, hoehe: hoehen.at(i)) }
    while gross - klein > 1pt {
      let mitte = (klein + gross) / 2
      if niedriger(mitte) { gross = mitte } else { klein = mitte }
    }
    breiten.at(i) = gross
    hoehen.at(i) = hoehe(i, gross)
  }
}

// Hält jede Fundstelle in einer Zeile zusammen
#let ganz(muster, inhalt) = {
  show muster: box
  inhalt
}

// Breite jeder Fußspalte nach ihrem Inhalt, keine schmaler als 25 mm, und die gesetzten Spalten dazu. Passt überall alles, sind
// sie gleich breit; sonst geben die anderen ab, was sie übrig haben. Reicht der Platz nicht für jede Zeile, wird der Fuß so
// niedrig wie möglich und nie höher als mit gleich breiten Spalten. Solange das geht, bleiben alle Wörter und jede IBAN ganz,
// sonst alle Wörter, sonst möglichst das, was auch in gleich breiten Spalten ganz bliebe.
#let spalten-setzen(spalten, platz, run-style) = {
  let gleich = platz / spalten.len()
  let mindestens = calc.min(25mm.to-absolute(), gleich)
  let bedarf = spalten.map(zeilen => spaltenbedarf(zeilen, run-style))
  let (wort, iban, zeile) = ("wort", "iban", "zeile").map(art => bedarf.map(b => calc.max(mindestens, b.at(art))))
  let frei(i, breite) = footer-layout-col(spalten.at(i), breite, run-style)
  let mit-iban(i, breite) = ganz(iban-muster, frei(i, breite))
  let gesetzt(breiten, spalte) = (breiten: breiten, spalten: breiten.enumerate().map(((i, breite)) => spalte(i, breite)))
  if zeile.sum() <= platz { return gesetzt(gleichmaessig(platz, zeile, spalten.map(_ => platz)), frei) }
  let hoehe(spalte) = (i, breite) => measure(block(width: breite, spalte(i, breite))).height
  let bisher = calc.max(..range(spalten.len()).map(i => hoehe(frei)(i, gleich))) + 0.1pt
  let hoechstens-gleich(breiten) = breiten.map(breite => calc.min(breite, gleich))
  let ganz-bei-gleich = iban.zip(hoechstens-gleich(wort)).map(((i, w)) => if i <= gleich { i } else { w })
  let stufen = ((iban, mit-iban), (wort, frei), (ganz-bei-gleich, mit-iban), (hoechstens-gleich(wort), frei))
  for (nummer, (unten, spalte)) in stufen.enumerate() {
    if unten.sum() > platz { continue }
    let fuss = niedrigster-fuss(unten, platz, hoehe(spalte))
    if fuss.hoehe <= bisher or nummer == stufen.len() - 1 {
      return gesetzt(gleichmaessig(platz, fuss.breiten, fuss.breiten.zip(zeile).map(((breite, z)) => calc.max(breite, z))), spalte)
    }
  }
}

// Die Spalten des Fußes nebeneinander: eigene (footerRows, footerFormatted) oder die automatischen (footer), dazu die
// Registerangaben als weitere Spalte (`register`, je Angabe eine Zeile). look.footerAlign „unten“ stellt die letzten Zeilen
// auf eine Linie (#2046).
#let fussspalten(d, breite, farbe, run-style, register: ()) = {
  set text(size: 7pt, fill: farbe)
  set par(leading: 0.45em)
  let schlicht(inhalt) = (runs: ((text: inhalt, bold: false, italic: false, underline: false),))
  let eigene = d.at("footerRows", default: none)
  let formatiert = d.at("footerFormatted", default: none)
  let spalten = if eigene != none { eigene } else if formatiert != none { formatiert.map(zeilen => zeilen.map(runs => (runs: runs))) } else {
    d.footer.map(zeilen => zeilen.map(schlicht))
  }
  if register.len() > 0 { spalten.push(register.map(schlicht)) }
  let luecke = 6mm
  // Typst trennt Webadressen von sich aus. Eine, die passt, bleibt ganz; die übrigen haben ihre Umbruchstellen aus footer-wrap.
  show regex("(?:https?://|www\\.)\\S+"): box
  context {
    let fuss = spalten-setzen(spalten, (breite - luecke * (spalten.len() - 1)).to-absolute(), run-style)
    grid(
      columns: fuss.breiten,
      column-gutter: luecke,
      align: if d.at("look", default: (:)).at("footerAlign", default: "oben") == "unten" { bottom } else { top },
      ..fuss.spalten,
    )
  }
}

// Eine auto-Spalte behält bei kurzen Nummern ihre natürliche Breite. Nur eine überlange Nummer
// bekommt einen begrenzten Kasten, damit für Beschreibung und Beträge Platz bleibt.
#let nummernfeld(inhalt, breite) = context {
  if measure(text(inhalt)).width <= breite { inhalt } else { box(width: breite, umbrechbar(inhalt, breite)) }
}
