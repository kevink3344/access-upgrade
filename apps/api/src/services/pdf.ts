import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

/**
 * Renders HTML to a PDF using a Chromium-family browser.
 *
 * Two sources, in order:
 *
 *  1. A browser already installed on the machine (CHROME_PATH, then the usual
 *     Windows/Linux/macOS locations). This is the dev-machine path.
 *  2. A Puppeteer-managed Chromium in the app's cache directory. Azure's
 *     Linux App Service image ships no browser, so the deploy step installs
 *     one this way and the app finds it in the cache.
 *
 * Deliberately not Playwright: the deploy artifact is a plain Node package, and
 * Puppeteer's own download is a single directory that can be pointed at a
 * location on the persistent disk. Headless Chrome's `--print-to-pdf` produces
 * the same output for a fixed 8.5x11 layout.
 */

/**
 * Where a managed Chromium may live.
 *
 * The deploy workflow installs it into the package's own `.cache/puppeteer`,
 * which lands beside `dist/` on App Service. Puppeteer's default is under the
 * home directory, which is a *different* place on App Service (`/home` vs
 * `/home/site/wwwroot`), so both are searched. PUPPETEER_CACHE_DIR wins if set.
 */
function managedCacheDirs(): string[] {
  if (process.env.PUPPETEER_CACHE_DIR) return [process.env.PUPPETEER_CACHE_DIR];

  // dist/services/pdf.js -> dist -> package root
  const here = path.dirname(fileURLToPath(import.meta.url));
  const packageRoot = path.resolve(here, '..', '..');

  return [
    // Where the deploy workflow installs it. Not dot-prefixed: upload-artifact
    // skips hidden directories, so a `.cache` copy never reaches the server.
    path.join(packageRoot, 'puppeteer-cache'),
    path.join(packageRoot, '.cache', 'puppeteer'),
    path.join(os.homedir(), '.cache', 'puppeteer'),
  ];
}

const MANAGED_CACHE = managedCacheDirs()[0]!;

const CANDIDATES = [
  // Explicit override wins, for environments with an unusual install path.
  process.env.CHROME_PATH,
  // Windows
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  // Linux (App Service image, if a browser is ever present)
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/microsoft-edge',
  // macOS
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean) as string[];

let cachedBrowser: string | null | undefined;

/**
 * Resolves the executable to use.
 *
 * The managed cache is searched by walking it rather than by a fixed path,
 * because Puppeteer names the directory after the exact Chrome build, which
 * changes on every upgrade.
 */
async function findManagedChromium(): Promise<string | null> {
  const exe = process.platform === 'win32' ? 'chrome.exe' : 'chrome';

  async function walk(dir: string, depth: number): Promise<string | null> {
    if (depth > 4) return null;

    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return null;
    }

    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const found = await walk(full, depth + 1);
        if (found) return found;
      } else if (entry.name === exe) {
        return full;
      }
    }
    return null;
  }

  for (const dir of managedCacheDirs()) {
    const found = await walk(dir, 0);
    if (found) return found;
  }
  return null;
}

export async function findBrowser(): Promise<string | null> {
  if (cachedBrowser !== undefined) return cachedBrowser;

  for (const candidate of CANDIDATES) {
    try {
      await fs.access(candidate);
      cachedBrowser = candidate;
      return candidate;
    } catch {
      // try the next one
    }
  }

  const managed = await findManagedChromium();
  cachedBrowser = managed;
  return managed;
}

/** Clears the memoised lookup, so a newly installed browser is picked up. */
export function resetBrowserCache(): void {
  cachedBrowser = undefined;
}

export class PdfUnavailableError extends Error {
  constructor() {
    super(
      'No Chromium-family browser found for PDF rendering. Set CHROME_PATH to the browser executable.',
    );
    this.name = 'PdfUnavailableError';
  }
}

/**
 * Shared objects Chrome links against, and the Debian packages that provide
 * them. Checked with `ldconfig -p` rather than `dpkg -s`: the App Service
 * image can report a package installed while the library file is missing.
 */
const CHROME_LIBS: [lib: string, pkg: string][] = [
  ['libglib-2.0.so.0', 'libglib2.0-0'],
  ['libnss3.so', 'libnss3'],
  ['libatk-1.0.so.0', 'libatk1.0-0'],
  ['libatk-bridge-2.0.so.0', 'libatk-bridge2.0-0'],
  ['libcups.so.2', 'libcups2'],
  ['libdrm.so.2', 'libdrm2'],
  ['libxkbcommon.so.0', 'libxkbcommon0'],
  ['libXcomposite.so.1', 'libxcomposite1'],
  ['libXdamage.so.1', 'libxdamage1'],
  ['libXfixes.so.3', 'libxfixes3'],
  ['libXrandr.so.2', 'libxrandr2'],
  ['libgbm.so.1', 'libgbm1'],
  ['libpango-1.0.so.0', 'libpango-1.0-0'],
  ['libcairo.so.2', 'libcairo2'],
  ['libasound.so.2', 'libasound2'],
];


interface ChromeDeb {
  /** Shared objects this package provides, used to pick only what is missing. */
  libs: string[];
  url: string;
}

/**
 * Chrome's runtime libraries and their dependency closure for Ubuntu 22.04
 * (jammy), the base of the App Service Linux image. Every URL was checked to
 * return 200. Pinned versions beat guessing package names: Ubuntu 24.04 renamed
 * several (libglib2.0-0t64, libcups2t64, libasound2t64), so a name that exists
 * on one image 404s on the other.
 */
const CHROME_DEB_BUNDLE: ChromeDeb[] = [
  { libs: ['coreutils_8.32-4.1ubuntu1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/c/coreutils/coreutils_8.32-4.1ubuntu1_amd64.deb' },
  { libs: ['debconf_1.5.79ubuntu1_all.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/d/debconf/debconf_1.5.79ubuntu1_all.deb' },
  { libs: ['fontconfig_2.13.1-4.2ubuntu5_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/f/fontconfig/fontconfig_2.13.1-4.2ubuntu5_amd64.deb' },
  { libs: ['fontconfig-config_2.13.1-4.2ubuntu5_all.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/f/fontconfig/fontconfig-config_2.13.1-4.2ubuntu5_all.deb' },
  { libs: ['fonts-dejavu-core_2.37-2build1_all.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/f/fonts-dejavu/fonts-dejavu-core_2.37-2build1_all.deb' },
  { libs: ['gcc-12-base_12-20220319-1ubuntu1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/g/gcc-12/gcc-12-base_12-20220319-1ubuntu1_amd64.deb' },
  { libs: ['libasound2_1.2.6.1-1ubuntu1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/a/alsa-lib/libasound2_1.2.6.1-1ubuntu1_amd64.deb' },
  { libs: ['libasound2-data_1.2.6.1-1ubuntu1_all.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/a/alsa-lib/libasound2-data_1.2.6.1-1ubuntu1_all.deb' },
  { libs: ['libatk1.0-0_2.36.0-3build1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/a/atk1.0/libatk1.0-0_2.36.0-3build1_amd64.deb' },
  { libs: ['libatk1.0-data_2.36.0-3build1_all.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/a/atk1.0/libatk1.0-data_2.36.0-3build1_all.deb' },
  { libs: ['libatk-bridge2.0-0_2.38.0-3_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/a/at-spi2-atk/libatk-bridge2.0-0_2.38.0-3_amd64.deb' },
  { libs: ['libatspi2.0-0_2.44.0-3_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/a/at-spi2-core/libatspi2.0-0_2.44.0-3_amd64.deb' },
  { libs: ['libavahi-client3_0.8-5ubuntu5_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/a/avahi/libavahi-client3_0.8-5ubuntu5_amd64.deb' },
  { libs: ['libavahi-common3_0.8-5ubuntu5_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/a/avahi/libavahi-common3_0.8-5ubuntu5_amd64.deb' },
  { libs: ['libavahi-common-data_0.8-5ubuntu5_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/a/avahi/libavahi-common-data_0.8-5ubuntu5_amd64.deb' },
  { libs: ['libblkid1_2.37.2-4ubuntu3_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/u/util-linux/libblkid1_2.37.2-4ubuntu3_amd64.deb' },
  { libs: ['libbrotli1_1.0.9-2build6_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/b/brotli/libbrotli1_1.0.9-2build6_amd64.deb' },
  { libs: ['libbsd0_0.11.5-1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libb/libbsd/libbsd0_0.11.5-1_amd64.deb' },
  { libs: ['libc6_2.35-0ubuntu3_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/g/glibc/libc6_2.35-0ubuntu3_amd64.deb' },
  { libs: ['libcairo2_1.16.0-5ubuntu2_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/c/cairo/libcairo2_1.16.0-5ubuntu2_amd64.deb' },
  { libs: ['libcom-err2_1.46.5-2ubuntu1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/e/e2fsprogs/libcom-err2_1.46.5-2ubuntu1_amd64.deb' },
  { libs: ['libcrypt1_4.4.27-1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libx/libxcrypt/libcrypt1_4.4.27-1_amd64.deb' },
  { libs: ['libcups2_2.4.1op1-1ubuntu4_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/c/cups/libcups2_2.4.1op1-1ubuntu4_amd64.deb' },
  { libs: ['libdatrie1_0.2.13-2_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libd/libdatrie/libdatrie1_0.2.13-2_amd64.deb' },
  { libs: ['libdbus-1-3_1.12.20-2ubuntu4_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/d/dbus/libdbus-1-3_1.12.20-2ubuntu4_amd64.deb' },
  { libs: ['libdrm2_2.4.110-1ubuntu1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libd/libdrm/libdrm2_2.4.110-1ubuntu1_amd64.deb' },
  { libs: ['libdrm-common_2.4.110-1ubuntu1_all.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libd/libdrm/libdrm-common_2.4.110-1ubuntu1_all.deb' },
  { libs: ['libexpat1_2.4.7-1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/e/expat/libexpat1_2.4.7-1_amd64.deb' },
  { libs: ['libffi8_3.4.2-4_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libf/libffi/libffi8_3.4.2-4_amd64.deb' },
  { libs: ['libfontconfig1_2.13.1-4.2ubuntu5_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/f/fontconfig/libfontconfig1_2.13.1-4.2ubuntu5_amd64.deb' },
  { libs: ['libfreetype6_2.11.1+dfsg-1build1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/f/freetype/libfreetype6_2.11.1+dfsg-1build1_amd64.deb' },
  { libs: ['libfribidi0_1.0.8-2ubuntu3_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/f/fribidi/libfribidi0_1.0.8-2ubuntu3_amd64.deb' },
  { libs: ['libgbm1_22.0.1-1ubuntu2_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/m/mesa/libgbm1_22.0.1-1ubuntu2_amd64.deb' },
  { libs: ['libgcc-s1_12-20220319-1ubuntu1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/g/gcc-12/libgcc-s1_12-20220319-1ubuntu1_amd64.deb' },
  { libs: ['libglib2.0-0_2.72.1-1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/g/glib2.0/libglib2.0-0_2.72.1-1_amd64.deb' },
  { libs: ['libgmp10_6.2.1+dfsg-3ubuntu1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/g/gmp/libgmp10_6.2.1+dfsg-3ubuntu1_amd64.deb' },
  { libs: ['libgnutls30_3.7.3-4ubuntu1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/g/gnutls28/libgnutls30_3.7.3-4ubuntu1_amd64.deb' },
  { libs: ['libgraphite2-3_1.3.14-1build2_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/g/graphite2/libgraphite2-3_1.3.14-1build2_amd64.deb' },
  { libs: ['libgssapi-krb5-2_1.19.2-2_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/k/krb5/libgssapi-krb5-2_1.19.2-2_amd64.deb' },
  { libs: ['libharfbuzz0b_2.7.4-1ubuntu3_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/h/harfbuzz/libharfbuzz0b_2.7.4-1ubuntu3_amd64.deb' },
  { libs: ['libhogweed6_3.7.3-1build2_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/n/nettle/libhogweed6_3.7.3-1build2_amd64.deb' },
  { libs: ['libidn2-0_2.3.2-2build1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libi/libidn2/libidn2-0_2.3.2-2build1_amd64.deb' },
  { libs: ['libk5crypto3_1.19.2-2_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/k/krb5/libk5crypto3_1.19.2-2_amd64.deb' },
  { libs: ['libkeyutils1_1.6.1-2ubuntu3_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/k/keyutils/libkeyutils1_1.6.1-2ubuntu3_amd64.deb' },
  { libs: ['libkrb5-3_1.19.2-2_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/k/krb5/libkrb5-3_1.19.2-2_amd64.deb' },
  { libs: ['libkrb5support0_1.19.2-2_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/k/krb5/libkrb5support0_1.19.2-2_amd64.deb' },
  { libs: ['libmd0_1.0.4-1build1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libm/libmd/libmd0_1.0.4-1build1_amd64.deb' },
  { libs: ['libmount1_2.37.2-4ubuntu3_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/u/util-linux/libmount1_2.37.2-4ubuntu3_amd64.deb' },
  { libs: ['libnettle8_3.7.3-1build2_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/n/nettle/libnettle8_3.7.3-1build2_amd64.deb' },
  { libs: ['libnspr4_4.32-3build1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/n/nspr/libnspr4_4.32-3build1_amd64.deb' },
  { libs: ['libnss3_3.68.2-0ubuntu1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/n/nss/libnss3_3.68.2-0ubuntu1_amd64.deb' },
  { libs: ['libp11-kit0_0.24.0-6build1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/p/p11-kit/libp11-kit0_0.24.0-6build1_amd64.deb' },
  { libs: ['libpango-1.0-0_1.50.6+ds-2_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/p/pango1.0/libpango-1.0-0_1.50.6+ds-2_amd64.deb' },
  { libs: ['libpcre2-8-0_10.39-3build1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/p/pcre2/libpcre2-8-0_10.39-3build1_amd64.deb' },
  { libs: ['libpcre3_8.39-13build5_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/p/pcre3/libpcre3_8.39-13build5_amd64.deb' },
  { libs: ['libpixman-1-0_0.40.0-1build4_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/p/pixman/libpixman-1-0_0.40.0-1build4_amd64.deb' },
  { libs: ['libpng16-16_1.6.37-3build5_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libp/libpng1.6/libpng16-16_1.6.37-3build5_amd64.deb' },
  { libs: ['libselinux1_3.3-1build2_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libs/libselinux/libselinux1_3.3-1build2_amd64.deb' },
  { libs: ['libsqlite3-0_3.37.2-2_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/s/sqlite3/libsqlite3-0_3.37.2-2_amd64.deb' },
  { libs: ['libssl3_3.0.2-0ubuntu1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/o/openssl/libssl3_3.0.2-0ubuntu1_amd64.deb' },
  { libs: ['libstdc++6_12-20220319-1ubuntu1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/g/gcc-12/libstdc++6_12-20220319-1ubuntu1_amd64.deb' },
  { libs: ['libsystemd0_249.11-0ubuntu3_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/s/systemd/libsystemd0_249.11-0ubuntu3_amd64.deb' },
  { libs: ['libtasn1-6_4.18.0-4build1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libt/libtasn1-6/libtasn1-6_4.18.0-4build1_amd64.deb' },
  { libs: ['libthai0_0.1.29-1build1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libt/libthai/libthai0_0.1.29-1build1_amd64.deb' },
  { libs: ['libthai-data_0.1.29-1build1_all.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libt/libthai/libthai-data_0.1.29-1build1_all.deb' },
  { libs: ['libunistring2_1.0-1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libu/libunistring/libunistring2_1.0-1_amd64.deb' },
  { libs: ['libuuid1_2.37.2-4ubuntu3_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/u/util-linux/libuuid1_2.37.2-4ubuntu3_amd64.deb' },
  { libs: ['libwayland-server0_1.20.0-1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/w/wayland/libwayland-server0_1.20.0-1_amd64.deb' },
  { libs: ['libx11-6_1.7.5-1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libx/libx11/libx11-6_1.7.5-1_amd64.deb' },
  { libs: ['libx11-data_1.7.5-1_all.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libx/libx11/libx11-data_1.7.5-1_all.deb' },
  { libs: ['libxau6_1.0.9-1build5_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libx/libxau/libxau6_1.0.9-1build5_amd64.deb' },
  { libs: ['libxcb1_1.14-3ubuntu3_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libx/libxcb/libxcb1_1.14-3ubuntu3_amd64.deb' },
  { libs: ['libxcb-render0_1.14-3ubuntu3_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libx/libxcb/libxcb-render0_1.14-3ubuntu3_amd64.deb' },
  { libs: ['libxcb-shm0_1.14-3ubuntu3_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libx/libxcb/libxcb-shm0_1.14-3ubuntu3_amd64.deb' },
  { libs: ['libxcomposite1_0.4.5-1build2_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libx/libxcomposite/libxcomposite1_0.4.5-1build2_amd64.deb' },
  { libs: ['libxdamage1_1.1.5-2build2_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libx/libxdamage/libxdamage1_1.1.5-2build2_amd64.deb' },
  { libs: ['libxdmcp6_1.1.3-0ubuntu5_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libx/libxdmcp/libxdmcp6_1.1.3-0ubuntu5_amd64.deb' },
  { libs: ['libxext6_1.3.4-1build1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libx/libxext/libxext6_1.3.4-1build1_amd64.deb' },
  { libs: ['libxfixes3_6.0.0-1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libx/libxfixes/libxfixes3_6.0.0-1_amd64.deb' },
  { libs: ['libxi6_1.8-1build1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libx/libxi/libxi6_1.8-1build1_amd64.deb' },
  { libs: ['libxkbcommon0_1.4.0-1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libx/libxkbcommon/libxkbcommon0_1.4.0-1_amd64.deb' },
  { libs: ['libxrandr2_1.5.2-1build1_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libx/libxrandr/libxrandr2_1.5.2-1build1_amd64.deb' },
  { libs: ['libxrender1_0.9.10-1build4_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/libx/libxrender/libxrender1_0.9.10-1build4_amd64.deb' },
  { libs: ['sensible-utils_0.0.17_all.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/s/sensible-utils/sensible-utils_0.0.17_all.deb' },
  { libs: ['ucf_3.0043_all.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/u/ucf/ucf_3.0043_all.deb' },
  { libs: ['xkb-data_2.33-1_all.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/x/xkeyboard-config/xkb-data_2.33-1_all.deb' },
  { libs: ['zlib1g_1.2.11.dfsg-2ubuntu9_amd64.deb'], url: 'http://archive.ubuntu.com/ubuntu/pool/main/z/zlib/zlib1g_1.2.11.dfsg-2ubuntu9_amd64.deb' },
];
let libsAttempted = false;

async function run(
  cmd: string,
  args: string[],
  opts: { cwd?: string } = {},
): Promise<{ ok: boolean; out: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      timeout: 120_000,
      cwd: opts.cwd,
    });
    return { ok: true, out: `${stdout}\n${stderr}` };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, out: `${e.stdout ?? ''}\n${e.stderr ?? ''}\n${e.message ?? ''}` };
  }
}

async function runPrivileged(args: string[]): Promise<{ ok: boolean; out: string }> {
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  return isRoot ? run(args[0]!, args.slice(1)) : run('sudo', args);
}

/**
 * Installs Chrome's runtime libraries when they are missing.
 *
 * The startup script does this on boot, but it does not always run on App
 * Service (the wrapper can be skipped or fail before its first echo), and the
 * failure mode is a silent 500 on every PDF. Doing it here, lazily on the
 * first render, means PDFs work whichever way the app was started.
 *
 * Linux only, best-effort, and at most once per process: the first PDF pays
 * the apt-get cost, later ones are free.
 */
async function ensureChromeLibs(): Promise<void> {
  if (process.platform !== 'linux' || libsAttempted) return;
  libsAttempted = true;

  // ldconfig lives in sbin, which is not always on the PATH App Service gives
  // a Node process. Try it directly, then the usual locations.
  let ldconfig = await run('ldconfig', ['-p']);
  if (!ldconfig.ok) {
    for (const p of ['/sbin/ldconfig', '/usr/sbin/ldconfig', '/bin/ldconfig']) {
      ldconfig = await run(p, ['-p']);
      if (ldconfig.ok) break;
    }
  }
  if (!ldconfig.ok) {
    console.log(`[pdf] could not run ldconfig: ${ldconfig.out.trim().slice(0, 200)}`);
    return;
  }

  const missing = CHROME_LIBS.filter(([lib]) => !ldconfig.out.includes(lib));
  if (missing.length === 0) return;

  console.log(`[pdf] missing libraries: ${missing.map(([l]) => l).join(', ')}`);

  // apt-get is not guaranteed to work on App Service: the process may not be
  // root, the package feed may be unreachable, and the image's package names
  // may not match the Ubuntu release Chrome was built for. Unpack the pinned
  // bundle into a temp dir and point the loader at it — no root needed.
  await fetchLibsIntoUserDir(missing);
}

/**
 * Downloads the missing libraries as .deb packages and unpacks them into a
 * directory the browser process can use via LD_LIBRARY_PATH.
 *
 * No root needed: `dpkg-deb -x` works as an unprivileged user, and the Chrome
 * process inherits LD_LIBRARY_PATH from us. This is the fallback for an App
 * Service where apt-get is blocked.
 */
async function fetchLibsIntoUserDir(missing: [lib: string, pkg: string][]): Promise<void> {
  const dir = path.join(os.tmpdir(), 'pe-chrome-libs');
  await fs.mkdir(dir, { recursive: true });

  // The bundle below is the full dependency closure for Chrome's libraries on
  // Ubuntu 22.04 (jammy), which is what App Service's Linux image is based
  // on. Every URL was checked to return 200. Pinning them beats guessing
  // package names: Ubuntu 24.04 renamed several (libglib2.0-0t64, libcups2t64,
  // libasound2t64), so a name that exists on one image 404s on the other.
  //
  // The whole bundle is fetched, not just the packages named by `missing`:
  // the closure contains every library Chrome needs, and a partial set would
  // fail on the next missing object anyway.
  let fetchedCount = 0;
  for (const { url } of CHROME_DEB_BUNDLE) {
    const name = url.slice(url.lastIndexOf('/') + 1);
    const deb = path.join(dir, name);
    const fetched = await run('curl', ['-fsSL', '-o', deb, url]);
    if (!fetched.ok) {
      console.log(`[pdf] could not fetch ${name}: ${fetched.out.trim().slice(0, 200)}`);
      continue;
    }
    fetchedCount++;
    const unpacked = await run('dpkg-deb', ['-x', deb, dir]);
    if (!unpacked.ok) {
      console.log(`[pdf] could not unpack ${name}: ${unpacked.out.trim().slice(0, 200)}`);
    }
  }

  // The .deb layout puts shared objects in usr/lib/x86_64-linux-gnu, but
  // some packages use lib/x86_64-linux-gnu or a subdirectory. Walk the tree
  // and add every directory that holds a .so, so the loader finds them all.
  const libDirs = await findLibDirs(dir);
  const existing = process.env.LD_LIBRARY_PATH;
  process.env.LD_LIBRARY_PATH = existing
    ? `${libDirs.join(':')}:${existing}`
    : libDirs.join(':');

  console.log(
    `[pdf] unpacked ${fetchedCount}/${CHROME_DEB_BUNDLE.length} libraries; LD_LIBRARY_PATH=${process.env.LD_LIBRARY_PATH}`,
  );
}

async function findLibDirs(root: string): Promise<string[]> {
  const out = new Set<string>();

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 6) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
      } else if (entry.name.includes('.so')) {
        out.add(dir);
      }
    }
  }

  await walk(root, 0);
  return [...out];
}

/**
 * @param html Full HTML document. Images must already be data URIs — the
 *             renderer loads from a temp file and must not make network calls.
 */
export async function renderPdf(html: string): Promise<Buffer> {
  const browser = await findBrowser();
  if (!browser) throw new PdfUnavailableError();

  await ensureChromeLibs();

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pe-cert-'));
  const htmlPath = path.join(dir, 'certificate.html');
  const pdfPath = path.join(dir, 'certificate.pdf');

  try {
    await fs.writeFile(htmlPath, html, 'utf8');

    const args = [
      '--headless',
      '--disable-gpu',
      '--no-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-dev-shm-usage',
      // The template owns all spacing, so preview and print cannot diverge.
      '--no-pdf-header-footer',
      '--print-to-pdf-no-header',
      `--print-to-pdf=${pdfPath}`,
      // Give fonts and images a moment to settle before printing.
      '--virtual-time-budget=5000',
      `file:///${htmlPath.replace(/\\/g, '/')}`,
    ];

    try {
      await execFileAsync(browser, args, {
        timeout: 60_000,
        windowsHide: true,
        env: process.env,
      });
    } catch (err) {
      const e = err as { stderr?: string; message?: string };
      console.error(`[pdf] chromium failed: ${(e.stderr ?? e.message ?? '').trim().slice(0, 500)}`);
      throw err;
    }

    return await fs.readFile(pdfPath);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** What the capabilities endpoint reports, so the UI can explain itself. */
export interface PdfCapability {
  available: boolean;
  /** The executable in use, or null. Safe to expose: it is a path, not a secret. */
  browserPath: string | null;
  /** Every directory searched for a managed browser, for troubleshooting. */
  searchedDirs: string[];
}

export async function pdfCapability(): Promise<PdfCapability> {
  const browser = await findBrowser();
  return {
    available: browser !== null,
    browserPath: browser,
    searchedDirs: managedCacheDirs(),
  };
}
