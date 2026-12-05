#!/bin/sh
# Bun's headless Chrome disables hardware acceleration. MapLibre needs WebGL2.
set -eu
if [ -n "${MOI_VISUAL_CHROME:-}" ]; then
  chrome=$MOI_VISUAL_CHROME
elif [ "$(uname -s)" = Darwin ]; then
  chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
else
  chrome=$(command -v google-chrome || command -v google-chrome-stable || command -v chromium || command -v chromium-browser)
fi
exec "$chrome" "$@" --use-angle=swiftshader --enable-unsafe-swiftshader
