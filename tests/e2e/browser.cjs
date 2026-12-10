/**
 * Shared browser bootstrap for the e2e tests: finds Playwright and a Chrome/Chromium binary by itself.
 *
 * Playwright lookup order: local node_modules, E2E_PLAYWRIGHT_PATH, NODE_PATH, global `npm root -g`,
 * then `playwright-core` in the same places. Binary lookup order: CHROME_PATH, playwright's own
 * executable, a headless shell inside PLAYWRIGHT_BROWSERS_PATH / ~/.cache/ms-playwright, then common system paths.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');

const NAMES = ['playwright', 'playwright-core'];

function searchRoots() {
  const roots = [path.resolve(__dirname, '..', '..', 'node_modules')];
  if (process.env.E2E_PLAYWRIGHT_PATH) roots.push(process.env.E2E_PLAYWRIGHT_PATH);
  for (const dir of (process.env.NODE_PATH || '').split(path.delimiter)) if (dir) roots.push(dir);
  try { roots.push(execSync('npm root -g', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()); } catch (_) { /* npm missing */ }
  roots.push('/app/browser/node_modules', '/usr/local/lib/node_modules', '/usr/lib/node_modules');
  return roots;
}

function loadPlaywright() {
  const tried = [];
  for (const name of NAMES) {
    try { return require(name); } catch (_) { /* try the next place */ }
    for (const root of searchRoots()) {
      const candidate = path.isAbsolute(root) && path.basename(root) === name ? root : path.join(root, name);
      tried.push(candidate);
      try { return require(candidate); } catch (_) { /* keep looking */ }
    }
  }
  throw new Error('Playwright not found. Install it separately: `npm install --no-save playwright` (see docs/TESTING.md). Tried:\n  ' + tried.join('\n  '));
}

function findInBrowsersDir(dir) {
  if (!dir || !fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir).sort().reverse()) {
    if (!/^chromium(_headless_shell)?-/.test(entry)) continue;
    const stack = [path.join(dir, entry)];
    while (stack.length) {
      const current = stack.pop();
      let items;
      try { items = fs.readdirSync(current, { withFileTypes: true }); } catch (_) { continue; }
      for (const item of items) {
        const full = path.join(current, item.name);
        if (item.isDirectory()) stack.push(full);
        else if (['chrome', 'headless_shell', 'chrome-headless-shell', 'chrome.exe'].includes(item.name)) return full;
      }
    }
  }
  return null;
}

function findChrome(playwright) {
  const explicit = process.env.CHROME_PATH;
  if (explicit) return explicit;
  try {
    const own = playwright.chromium.executablePath();
    if (own && fs.existsSync(own)) return own;
  } catch (_) { /* no bundled browser */ }
  const fromDir = findInBrowsersDir(process.env.PLAYWRIGHT_BROWSERS_PATH) || findInBrowsersDir(path.join(os.homedir(), '.cache', 'ms-playwright'));
  if (fromDir) return fromDir;
  const common = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  return common.find((candidate) => fs.existsSync(candidate)) || null;
}

async function launchBrowser() {
  const playwright = loadPlaywright();
  const launchOptions = { headless: true, args: ['--no-sandbox', '--no-proxy-server'] };
  const executable = findChrome(playwright);
  if (executable) launchOptions.executablePath = executable;
  else launchOptions.channel = 'chrome';
  return playwright.chromium.launch(launchOptions);
}

module.exports = { loadPlaywright, findChrome, launchBrowser };
