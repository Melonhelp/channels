#!/usr/bin/env node
/**
 * Checks every relative Markdown link in the repository:
 *
 *   - the target file or directory exists,
 *   - when the target is a Markdown file (or the same file), the `#anchor`
 *     matches a heading in it.
 *
 * External links (http/https/mailto) are not fetched — this runs offline in CI.
 *
 *   node scripts/check-docs-links.mjs           # whole repo
 *   node scripts/check-docs-links.mjs docs      # one subtree
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const ROOT = path.resolve(path.join(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), '..'));
const IGNORED = new Set(['node_modules', '.git', 'dist', '.next', 'build', 'coverage', '.turbo', '.venv']);
const LINK = /(?<!\!)\[(?:[^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g;
const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const FENCE = /^\s{0,3}(```|~~~)/;

/** GitHub's heading → anchor slug, close enough for our purposes. */
function slugify(heading) {
  return heading
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_~]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-');
}

const anchorCache = new Map();

async function anchorsOf(file) {
  if (anchorCache.has(file)) return anchorCache.get(file);
  const anchors = new Set();
  try {
    const lines = (await readFile(file, 'utf8')).split(/\r?\n/);
    let inFence = false;
    for (const line of lines) {
      if (FENCE.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const match = HEADING.exec(line);
      if (!match) continue;
      const base = slugify(match[2]);
      if (!base) continue;
      // GitHub appends -1, -2… to duplicates.
      let slug = base;
      let n = 0;
      while (anchors.has(slug)) slug = `${base}-${++n}`;
      anchors.add(slug);
    }
  } catch {
    /* unreadable file — the existence check already reported it */
  }
  anchorCache.set(file, anchors);
  return anchors;
}

async function markdownFiles(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (IGNORED.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await markdownFiles(full, out);
    else if (entry.isFile() && /\.mdx?$/i.test(entry.name)) out.push(full);
  }
  return out;
}

function isExternal(target) {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target);
}

async function main() {
  const target = process.argv[2] ? path.resolve(ROOT, process.argv[2]) : ROOT;
  const files = await markdownFiles(target);
  const problems = [];
  let checked = 0;

  for (const file of files) {
    const source = await readFile(file, 'utf8');
    const lines = source.split(/\r?\n/);

    let inFence = false;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (FENCE.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;

      LINK.lastIndex = 0;
      let match;
      while ((match = LINK.exec(line)) !== null) {
        const raw = match[1];
        if (isExternal(raw) || raw.startsWith('<')) continue;
        checked += 1;

        const [pathPart, anchor] = splitAnchor(raw);
        const where = `${path.relative(ROOT, file)}:${i + 1}`;

        let resolved = file;
        if (pathPart) {
          resolved = path.resolve(path.dirname(file), decodeURIComponent(pathPart));
          if (!existsSync(resolved)) {
            problems.push(`${where}  missing target  ${raw}`);
            continue;
          }
        }

        if (!anchor) continue;

        const info = await stat(resolved);
        if (info.isDirectory()) continue;
        if (!/\.mdx?$/i.test(resolved)) continue;

        const anchors = await anchorsOf(resolved);
        if (!anchors.has(decodeURIComponent(anchor).toLowerCase())) {
          problems.push(`${where}  missing anchor  ${raw}`);
        }
      }
    }
  }

  console.log(`Checked ${checked} relative link(s) in ${files.length} Markdown file(s).`);
  if (problems.length > 0) {
    console.error(`\n${problems.length} broken link(s):\n`);
    for (const problem of problems) console.error(`  ${problem}`);
    process.exitCode = 1;
    return;
  }
  console.log('All relative links resolve.');
}

function splitAnchor(raw) {
  const hash = raw.indexOf('#');
  if (hash < 0) return [raw, ''];
  return [raw.slice(0, hash), raw.slice(hash + 1)];
}

await main();
