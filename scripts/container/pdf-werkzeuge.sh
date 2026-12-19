#!/bin/sh
# Im fertigen Wolfi-Image, auch indirekte Paketabhängigkeiten und einzeln kopierte Werkzeuge prüfen.
set -eu
pakete=$(apk info)
if echo "$pakete" | grep -i poppler; then
  echo "Poppler im Laufzeit-Image" >&2
  exit 1
fi
for befehl in pdftotext pdftoppm pdftocairo pdfinfo pdffonts pdfimages; do
  if command -v "$befehl"; then
    echo "$befehl im Laufzeit-Image" >&2
    exit 1
  fi
done
