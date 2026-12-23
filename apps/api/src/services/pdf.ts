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

  const pkgs = [...new Set(missing.map(([, pkg]) => pkg))];
  console.log(`[pdf] installing missing Chromium libraries: ${missing.map(([l]) => l).join(', ')}`);

  // apt-get is in /usr/bin, which is on PATH, but the process may not be root
  // and sudo may be absent; log the outcome so a failed install is visible.
  const update = await runPrivileged(['apt-get', 'update', '-qq']);
  if (!update.ok) console.log(`[pdf] apt-get update failed: ${update.out.trim().slice(0, 300)}`);
  const install = await runPrivileged([
    'apt-get',
    'install',
    '-y',
    '-qq',
    '--no-install-recommends',
    ...pkgs,
  ]);
  if (!install.ok) console.log(`[pdf] apt-get install failed: ${install.out.trim().slice(0, 300)}`);
  await runPrivileged(['ldconfig']);

  // apt-get is not guaranteed to succeed on App Service (no root, or the
  // package feed is unreachable). Fall back to fetching the .deb files
  // directly and unpacking them next to the browser, which needs no root.
  if (!install.ok) await fetchLibsIntoUserDir(missing);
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

  const pkgs = [...new Set(missing.map(([, pkg]) => pkg))];
  for (const pkg of pkgs) {
    const deb = path.join(dir, `${pkg}.deb`);
    // `apt-get download` resolves the exact version for this release; curl
    // against a fixed URL is the last resort if apt is unusable.
    let fetched = await run('apt-get', ['download', pkg], { cwd: dir });
    if (!fetched.ok) {
      fetched = await run('curl', [
        '-fsSL',
        '-o',
        deb,
        `http://archive.ubuntu.com/ubuntu/pool/main/${pkg.charAt(0)}/${pkg}/${pkg}_amd64.deb`,
      ]);
    }
    if (!fetched.ok) {
      console.log(`[pdf] could not fetch ${pkg}: ${fetched.out.trim().slice(0, 200)}`);
      continue;
    }
    const unpacked = await run('dpkg-deb', ['-x', deb, dir]);
    if (!unpacked.ok) {
      console.log(`[pdf] could not unpack ${pkg}: ${unpacked.out.trim().slice(0, 200)}`);
    }
  }

  const libDir = path.join(dir, 'usr', 'lib', 'x86_64-linux-gnu');
  process.env.LD_LIBRARY_PATH = process.env.LD_LIBRARY_PATH
    ? `${libDir}:${process.env.LD_LIBRARY_PATH}`
    : libDir;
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
      await execFileAsync(browser, args, { timeout: 60_000, windowsHide: true });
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
