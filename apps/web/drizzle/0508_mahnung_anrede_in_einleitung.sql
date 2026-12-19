-- Mahnung (#355): Die Anrede steht in der Einleitung, statt dass Haben sie fest davor setzt. Die Standard-Einleitungen der
-- Mahnstufen bekommen sie als erste Zeile, sonst fehlte sie auf der nächsten Mahnung. Eine eigene Anrede bleibt die
-- einzige. Länger als 2000 UTF-16-Einheiten wie im Formular wird kein Text (je Zeichen außerhalb der BMP eines mehr).
-- Dieselbe Regel wie withDunningSalutation in packages/core; hier in SQL, weil sie genau einmal laufen darf: Wer die
-- Anrede danach löscht, bekommt sie nicht wieder. \s trifft geschützte Leerzeichen nicht in jeder Locale. Ein archivierter Baustein ist kein Standard.
SELECT set_config('haben.actor', 'system:migration', true);--> statement-breakpoint
UPDATE "text_blocks" SET "text" = E'Sehr geehrte Damen und Herren,\n' || "text", "updated_at" = now()
  WHERE "standard_fuer" IN ('mahnstufe_1', 'mahnstufe_2', 'mahnstufe_3') AND "kind" = 'kopf'
    AND "text" !~* '^[\s\u00A0\u2007\u202F\uFEFF*_]*((sehr[\s\u00A0\u2007\u202F\uFEFF]+)?geehrte|werte|guten[\s\u00A0\u2007\u202F\uFEFF]+(tag|morgen|abend)|hallo|liebe|moin|servus|grüß)'
    AND 31 + char_length("text") + char_length(regexp_replace("text", '[^\U00010000-\U0010FFFF]', '', 'g')) <= 2000;--> statement-breakpoint
SELECT set_config('haben.actor', '', true);
