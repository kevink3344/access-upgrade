#!/usr/bin/env bash
# Startup command for Azure App Service.
#
# The app itself is plain Node. This wrapper exists for one reason: certificate
# PDFs are rendered by headless Chromium, and the Linux App Service image ships
# neither a browser nor the shared libraries Chrome needs. The deploy workflow
# installs the browser binary into .cache/puppeteer; this script installs the
# libraries, which must happen on the machine that actually runs the app.
#
# Every step is best-effort: if the libraries cannot be installed the app still
# starts, and the Certificates page reports that PDF rendering is unavailable
# rather than the whole site failing to boot.

set -u

# Work from the directory that actually holds the app, whichever workflow
# deployed it. The hand-written workflow copies this script to the package
# root; Azure's generated workflow uploads the repo as-is, so the script sits
# in scripts/ and the app is one level up. Resolving the root here means the
# same App Service startup command works either way.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -f "$SCRIPT_DIR/dist/server.js" ]; then
  APP_ROOT="$SCRIPT_DIR"
elif [ -f "$SCRIPT_DIR/../dist/server.js" ]; then
  APP_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
elif [ -f "$SCRIPT_DIR/../apps/api/dist/server.js" ]; then
  # Raw monorepo checkout: this is scripts/, the API is at apps/api.
  APP_ROOT="$(cd "$SCRIPT_DIR/../apps/api" && pwd)"
else
  echo "[startup] cannot find dist/server.js near $SCRIPT_DIR - starting anyway"
  APP_ROOT="$SCRIPT_DIR"
fi
cd "$APP_ROOT" || exit 1
echo "[startup] app root: $APP_ROOT"

CACHE_DIR="${PUPPETEER_CACHE_DIR:-$APP_ROOT/puppeteer-cache}"
export PUPPETEER_CACHE_DIR="$CACHE_DIR"

# Chrome needs these at runtime. apt-get is only available on the Debian-based
# images; on anything else this is skipped and CHROME_PATH can be set instead.
if command -v apt-get >/dev/null 2>&1; then
  # Check the shared objects Chrome actually links against, not apt package
  # names. The image ships some packages (e.g. libglib2.0-0) but not the
  # library file, so `dpkg -s` reports them present while Chrome still fails
  # with "error while loading shared libraries: libglib-2.0.so.0". `ldconfig
  # -p` lists every library the loader can actually find.
  MISSING=""
  for lib in libglib-2.0.so.0 libnss3.so libatk-1.0.so.0 libatk-bridge-2.0.so.0 \
             libcups.so.2 libdrm.so.2 libxkbcommon.so.0 libXcomposite.so.1 \
             libXdamage.so.1 libXfixes.so.3 libXrandr.so.2 libgbm.so.1 \
             libpango-1.0.so.0 libcairo.so.2 libasound.so.2; do
    ldconfig -p 2>/dev/null | grep -q "$lib" || MISSING="$MISSING $lib"
  done

  if [ -n "$MISSING" ]; then
    echo "[startup] installing Chromium runtime libraries:$MISSING"
    # The image runs as wwwroot by default; apt needs root.
    SUDO=""
    [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1 && SUDO="sudo"
    $SUDO apt-get update -qq >/dev/null 2>&1 || true
    # Install the packages that provide the missing libraries. libglib2.0-0
    # and friends are pulled in by the others, but name them explicitly so a
    # partial install still gets the one Chrome complained about.
    # shellcheck disable=SC2086
    $SUDO apt-get install -y -qq --no-install-recommends \
      libglib2.0-0 libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 \
      libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 \
      libgbm1 libpango-1.0-0 libcairo2 libasound2 >/dev/null 2>&1 \
      || echo "[startup] could not install some libraries - PDF rendering may be unavailable"
    # Refresh the loader cache so the newly installed libraries are found.
    $SUDO ldconfig >/dev/null 2>&1 || true
  else
    echo "[startup] Chromium runtime libraries already present"
  fi
else
  echo "[startup] apt-get not available - skipping Chromium library install"
fi

echo "[startup] starting the API"
exec node dist/server.js
