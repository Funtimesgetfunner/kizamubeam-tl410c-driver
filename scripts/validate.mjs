#!/usr/bin/env node
// Builds every plugin under plugins/. Same packer as KizamuBeam/kizamubeam-plugins
// (GPL-3.0-or-later); templates from that repo are not required here.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const packScript = join(root, 'scripts', 'plugin-pack.mjs');
const CATEGORY_RE = /^[a-z][a-z0-9-]{1,31}$/;
const RESERVED_CATEGORIES = new Set(['all', 'fav', 'recent', 'pack']);

function checkManifest(dir) {
  const raw = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8'));
  for (const p of raw.plugins ?? []) {
    if (p.category !== undefined) {
      if (typeof p.category !== 'string' || !CATEGORY_RE.test(p.category) || RESERVED_CATEGORIES.has(p.category)) {
        throw new Error(`${dir}/plugin.json (${p.id}): invalid category "${p.category}"`);
      }
    }
  }
}

function checkDir(dir) {
  console.log(`Checking plugin: ${dir}`);
  checkManifest(dir);
  execFileSync(process.execPath, [packScript, '--build', dir], { stdio: 'inherit' });
}

const pluginsDir = join(root, 'plugins');
let count = 0;
if (existsSync(pluginsDir)) {
  for (const name of readdirSync(pluginsDir).sort()) {
    const p = join(pluginsDir, name);
    if (!statSync(p).isDirectory()) continue;
    if (!existsSync(join(p, 'plugin.json'))) {
      throw new Error(`plugins/${name} is missing plugin.json`);
    }
    checkDir(p);
    count++;
  }
}

console.log(`Validated ${count} plugin(s).`);
