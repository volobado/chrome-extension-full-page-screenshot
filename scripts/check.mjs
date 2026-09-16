/**
 * Screenshotilka - repository checks.
 *
 * An unpacked extension has no build step and no test runner, so this script
 * is the only thing standing between a typo and a broken install. Every check
 * here exists because the corresponding mistake was actually made once.
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
function check(name, fn) {
  try {
    const note = fn();
    console.log(`  ok   ${name}${note ? ` (${note})` : ''}`);
  } catch (err) {
    failures++;
    console.error(`  FAIL ${name}\n       ${err.message}`);
  }
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === '.git' || entry === 'node_modules') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const files = walk(root);
const sourceFiles = files.filter((f) => ['.js', '.mjs', '.html', '.css', '.json', '.md'].includes(extname(f)));
const jsFiles = files.filter((f) => extname(f) === '.js');
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));

console.log('Screenshotilka checks\n');

check('every JavaScript file parses', () => {
  for (const file of jsFiles) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  }
  return `${jsFiles.length} files`;
});

check('no stray control characters in sources', () => {
  // Escape sequences written by hand once landed in editor.js as real NUL
  // bytes: valid JavaScript, but the file counts as binary everywhere else.
  for (const file of sourceFiles) {
    const bytes = readFileSync(file);
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      const allowed = b === 0x09 || b === 0x0a || b === 0x0d;
      if ((b < 0x20 && !allowed) || b === 0x7f) {
        throw new Error(`${file} has a control byte 0x${b.toString(16)} at offset ${i}`);
      }
    }
  }
  return `${sourceFiles.length} files`;
});

check('every file the manifest references exists', () => {
  const referenced = [
    manifest.background?.service_worker,
    manifest.action?.default_popup,
    manifest.options_page,
    ...Object.values(manifest.icons || {}),
    ...Object.values(manifest.action?.default_icon || {})
  ].filter(Boolean);

  for (const rel of referenced) {
    if (!existsSync(join(root, rel))) throw new Error(`manifest points at a missing ${rel}`);
  }
  return `${referenced.length} paths`;
});

check('every script and stylesheet an HTML page loads exists', () => {
  let count = 0;
  for (const file of files.filter((f) => extname(f) === '.html')) {
    const html = readFileSync(file, 'utf8');
    const refs = [
      ...html.matchAll(/<script[^>]+src="([^"]+)"/g),
      ...html.matchAll(/<link[^>]+href="([^"]+)"/g),
      ...html.matchAll(/<img[^>]+src="([^"]+)"/g)
    ].map((m) => m[1]);

    for (const ref of refs) {
      if (/^(https?:)?\/\//.test(ref)) throw new Error(`${file} loads a remote resource: ${ref}`);
      if (!existsSync(join(dirname(file), ref))) throw new Error(`${file} references a missing ${ref}`);
      count++;
    }
  }
  return `${count} references`;
});

check('every getElementById has a matching id in its page', () => {
  const pairs = [
    ['editor/editor.js', 'editor/editor.html'],
    ['options/options.js', 'options/options.html'],
    ['popup/popup.js', 'popup/popup.html']
  ];

  let count = 0;
  for (const [js, html] of pairs) {
    const script = readFileSync(join(root, js), 'utf8');
    const page = readFileSync(join(root, html), 'utf8');
    for (const match of script.matchAll(/getElementById\('([^']+)'\)/g)) {
      if (!page.includes(`id="${match[1]}"`)) {
        throw new Error(`${js} looks up #${match[1]}, which ${html} does not define`);
      }
      count++;
    }
  }
  return `${count} ids`;
});

check('the capture interval respects the browser rate limit', () => {
  // Chrome allows two captureVisibleTab calls per second. Anything faster
  // loses frames silently, which is how the first version produced striped
  // full-page screenshots.
  const worker = readFileSync(join(root, 'background/service-worker.js'), 'utf8');
  const interval = Number(worker.match(/CAPTURE_MIN_INTERVAL_MS\s*=\s*(\d+)/)?.[1]);
  if (!(interval >= 500)) throw new Error(`CAPTURE_MIN_INTERVAL_MS is ${interval}, expected at least 500`);

  const optionsHtml = readFileSync(join(root, 'options/options.html'), 'utf8');
  const min = Number(optionsHtml.match(/id="setting-scroll-delay"[^>]*min="(\d+)"/)?.[1]);
  if (!(min >= interval)) throw new Error(`the settings slider allows ${min} ms, below the ${interval} ms floor`);
  return `${interval} ms`;
});

check('no host permissions beyond activeTab', () => {
  // The extension reaches pages through activeTab alone. host_permissions or
  // a wide web_accessible_resources would expose it to every site.
  if (manifest.host_permissions?.length) throw new Error('host_permissions should stay empty');
  const war = manifest.web_accessible_resources || [];
  for (const entry of war) {
    if ((entry.matches || []).includes('<all_urls>')) {
      throw new Error('web_accessible_resources is exposed to <all_urls>');
    }
  }
  return 'activeTab only';
});

check('storage is unlimited and errors are reportable', () => {
  // Screenshots are stored as data URLs; without unlimitedStorage the 10 MB
  // quota is reached within a few captures. Without notifications a failure
  // is invisible to the user.
  for (const needed of ['unlimitedStorage', 'notifications', 'tabs']) {
    if (!manifest.permissions.includes(needed)) throw new Error(`permissions is missing ${needed}`);
  }
  return manifest.permissions.length + ' permissions';
});

check('the manifest version matches the changelog', () => {
  const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
  const latest = changelog.match(/^## (\d+\.\d+\.\d+)/m)?.[1];
  if (latest !== manifest.version) {
    throw new Error(`manifest says ${manifest.version}, changelog says ${latest}`);
  }
  return manifest.version;
});

console.log('');
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('All checks passed.');
