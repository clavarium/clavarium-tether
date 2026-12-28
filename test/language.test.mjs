// Everything in English (CONVENTIONS section 1): documents and code comments
// carry no French. Another language lives in a label file, never in a patch.
//
// What is read: every .md file (all lines), and the COMMENTS of code files
// (not their strings: interface strings are the business of the label files).
// What fails: an accented letter or a common French word.
// Exceptions: language-allow.json beside this file, one line each, with its
// reason: "files" (a path, or a folder ending in "/") and "names" (proper names
// that carry an accent). This file is exempt: it has to name what it refuses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const allow = JSON.parse(readFileSync(join(here, 'language-allow.json'), 'utf8'));

const ACCENTS = /[àâçéèêëîïôûùüÿœæÀÂÇÉÈÊËÎÏÔÛÙÜŸŒÆ«»]/;
// Common French words, whole words, as written or capitalised. Words that are
// also English or code (de, la, du, en, et, plus, canal...) are left out.
const WORDS = ['les', 'des', 'une', 'est', 'avec', 'dans', 'pour', 'sur', 'pas', 'sont', 'cette', 'ces',
  'nous', 'vous', 'votre', 'aucun', 'aucune', 'rien', 'tout', 'toute', 'mais', 'donc', 'puis', 'encore',
  'leur', 'qui', 'que', 'quand', 'avant', 'chaque', 'disque', 'fichier', 'introuvable', 'effacer', 'tapez'];
const WORD = new RegExp('(?<![\\w-])(' + WORDS.flatMap((w) => [w, w[0].toUpperCase() + w.slice(1)]).join('|') + ')(?![\\w-])', 'g');

// An example quoted between double quotes (or a code span in a document) is what the
// product says or what a test feeds it: it is not our own prose. In a document the
// quoted text is free; in a comment its words are allowed but its accents are not.
export function frenchIn(line, kind = 'md', names = Object.keys(allow.names || {})) {
  let l = line;
  for (const n of names) l = l.split(n).join(' ');
  if (kind === 'md') l = l.replace(/"[^"]*"|`[^`]*`/g, ' ');
  const acc = ACCENTS.exec(l);
  if (acc) return acc[0];
  // two French words on one line: a lone one is an English line quoting an example
  const words = l.replace(/"[^"]*"/g, '""').match(WORD) || [];
  return words.length >= 2 ? words[0] : null;
}

const C_LIKE = /\.(mjs|cjs|js|ts|c|h|css|php|html)$/;
const HASH_LIKE = /\.(sh|bash|py|ya?ml|toml)$/;

function stripStrings(s) {
  return s.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '""');
}

// The comment text of a code file, line by line: [lineNumber, text].
export function commentsOf(path, text) {
  const out = [];
  const lines = text.split('\n');
  let block = false;
  lines.forEach((raw, i) => {
    const n = i + 1;
    if (C_LIKE.test(path)) {
      let line = raw;
      let rest = '';
      while (line) {
        if (block) {
          const e = line.indexOf('*/');
          if (e < 0) { rest += ' ' + line; line = ''; } else { rest += ' ' + line.slice(0, e); line = line.slice(e + 2); block = false; }
          continue;
        }
        const code = stripStrings(line);
        // the earliest comment opener in the string-free copy; positions differ, so cut on the copy
        const m = (path.endsWith('.html') ? /\/\*|(?<![:\\/])\/\/|<!--/ : path.endsWith('.css') ? /\/\*/ : /\/\*|(?<![:\\/])\/\//).exec(code);
        if (!m) break;
        // find the same opener in the real line (strings replaced by "" only shorten it)
        const idx = realIndex(line, code, m.index);
        const opener = m[0];
        if (opener === '//') { rest += ' ' + line.slice(idx + 2); line = ''; } else if (opener === '/*') { block = true; line = line.slice(idx + 2); } else {
          const e = line.indexOf('-->', idx);
          if (e < 0) { rest += ' ' + line.slice(idx + 4); line = ''; } else { rest += ' ' + line.slice(idx + 4, e); line = line.slice(e + 3); }
        }
      }
      if (rest.trim()) out.push([n, rest.trim()]);
    } else if (HASH_LIKE.test(path) || /\.(sh)$/.test(path)) {
      if (raw.startsWith('#!')) return;
      const code = stripStrings(raw);
      const m = /(^|\s)#(?!\{|\()/.exec(code);
      if (m) {
        const idx = realIndex(raw, code, m.index + m[1].length);
        out.push([n, raw.slice(idx + 1).trim()]);
      }
    }
  });
  return out;
}

// Map a position in the string-stripped copy back to the real line.
function realIndex(real, stripped, pos) {
  let r = 0;
  let s = 0;
  const re = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/y;
  while (s < pos && r < real.length) {
    re.lastIndex = r;
    const m = re.exec(real);
    if (m) { r += m[0].length; s += 2; } else { r += 1; s += 1; }
  }
  return r;
}

function walk(dir, base, out) {
  for (const e of readdirSync(dir)) {
    if (e === '.git' || e === 'node_modules') continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, base, out); else out.push(relative(base, p));
  }
  return out;
}

function files(root) {
  try {
    return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
      .split('\n').filter(Boolean);
  } catch { return walk(root, root, []); }
}

function exempt(path) {
  if (path.endsWith('language.test.mjs')) return true;
  if (path.split('/').some((p) => p === 'i18n' || p === '_locales' || p === 'node_modules')) return true;
  return Object.keys(allow.files || {}).some((k) => (k.endsWith('/') ? path.startsWith(k) : path === k));
}

export function scan(root) {
  const bad = [];
  for (const path of files(root)) {
    if (exempt(path)) continue;
    const isMd = /\.md$/.test(path);
    if (!isMd && !C_LIKE.test(path) && !HASH_LIKE.test(path)) continue;
    let text;
    try { text = readFileSync(join(root, path), 'utf8'); } catch { continue; }
    const items = isMd ? text.split('\n').map((t, i) => [i + 1, t]) : commentsOf(path, text);
    for (const [n, t] of items) {
      const hit = frenchIn(t, isMd ? 'md' : 'comment');
      if (hit) bad.push(`${path}:${n}: "${hit}" -- ${t.trim().slice(0, 80)}`);
    }
  }
  return bad;
}

test('the detector flags French and lets English through', () => {
  assert.ok(frenchIn('Les fichiers sont dans le dossier'));
  assert.ok(frenchIn('a note, caf\u00e9', 'comment'));
  assert.equal(frenchIn('the label "Supprime ou \u00e9crase" stays'), null);
  assert.ok(frenchIn('café'));
  assert.equal(frenchIn('Files are in the folder, plain English'), null);
  assert.deepEqual(commentsOf('a.mjs', 'const a = "http://x"; // un mot\n/* deux\nlignes */ b();'), [[1, 'un mot'], [2, 'deux'], [3, 'lignes']]);
  assert.deepEqual(commentsOf('a.sh', '#!/bin/sh\n# note\nx=1 # tail'), [[2, 'note'], [3, 'tail']]);
});

test('documents and code comments are in English (CONVENTIONS section 1)', () => {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: here, encoding: 'utf8' }).trim();
  const bad = scan(root);
  assert.equal(bad.length, 0, `French in documents or comments (${bad.length}); translate it, or add one line with its reason to language-allow.json:\n` + bad.slice(0, Number(process.env.LANG_SHOW || 60)).join('\n'));
});

test('every exception says why', () => {
  for (const group of ['files', 'names']) {
    for (const [k, why] of Object.entries(allow[group] || {})) assert.ok(typeof why === 'string' && why.length > 8, `${group}: ${k} needs a reason`);
  }
});
