#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

# Builds unsigned focusgate.zip for Mozilla AMO signing without touching the signed focusgate.xpi
rm -f focusgate.zip
zip -r focusgate.zip \
  manifest.json \
  background.js \
  content.js \
  gate.html gate.css gate.js \
  popup.html popup.css popup.js \
  options.html options.css options.js \
  shared/ \
  icons/

echo "Packaged focusgate.zip (ready to upload to addons.mozilla.org for signing)."
echo "Note: Your signed focusgate.xpi was left untouched."
