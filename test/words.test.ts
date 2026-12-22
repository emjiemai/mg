import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { RU, UZ, translate } from '../src/words.ts';
import { NAMED } from '../src/i18n.ts';
import { ALL_PERMISSIONS, PERMISSIONS } from '../shared/permissions.ts';

// Values that are compared or sent, never shown, and the product name, which is the same in every language.
const SKIP = new Set(['RECEIPT_SUM', 'Table', 'bundle', 'cancel', 'cashback', 'failed', 'transfer', 'retail', 'supply', 'order', 'categories', 'scanned', 'draft', 'sent', 'finished', 'repricing', '1', 'EMG pos']);
const read = (dir: string, end: string) => readdirSync(dir).filter((f) => f.endsWith(end) && f !== 'words.ts').map((f) => readFileSync(`${dir}/${f}`, 'utf8')).join('\n');
test('every text on screen has a Russian and an Uzbek translation', () => {
  const keys = new Set<string>([...NAMED, ...Object.keys(PERMISSIONS), ...Object.values(PERMISSIONS).flatMap((g) => Object.values(g) as string[])]);
  assert.ok(ALL_PERMISSIONS.length);
  const ui = read('src', '.tsx'), server = read('server', '.ts');
  for (const m of ui.matchAll(/\bt\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g)) for (const q of m[1]!.matchAll(/'((?:[^'\\]|\\.)+)'/g)) keys.add(q[1]!);
  for (const m of ui.matchAll(/\}, '([A-Z][^']+)'\)/g)) keys.add(m[1]!);
  for (const m of ui.matchAll(/\bwarn = .*|const TYPES[\s\S]*?\n\];|const KINDS[\s\S]*?\n\];|STATUS: .*|const LABEL: .*|const state = .*|Damaged.*?Own use|label: '[^']+'|\{f\('\w+', '[^']+'|const presets: .*|\[\['Net revenue'.*?as const/g)) for (const q of m[0].matchAll(/'([A-Z0-9][^'_]*[a-z][^']*)'/g)) keys.add(q[1]!);
  for (const m of server.matchAll(/(?:title|section|label): '([^']+)'|\b[mqt]\('\w+', '([^']+)'|line\('([^']+)'|AppError\('([^']+)'|\bneed\([^\n]*, '([A-Z][^']+)'(?:, \d+)?\)|fail\('([^']+)'/g)) keys.add(m.slice(1).find(Boolean)!);
  const missing = [...keys].filter((k) => !SKIP.has(k) && !ALL_PERMISSIONS.includes(k) && k.trim() && (!RU[k] || !UZ[k]));
  assert.deepEqual(missing, []);
  for (const m of server.matchAll(/(?:AppError|need|fail)\([^\n]*?`([^`]+)`/g)) { const s = m[1]!.replace(/\$\{[^}]*\}/g, '7'); for (const d of [RU, UZ]) assert.notEqual(translate(s, d), s, s); }
});
test('messages with names and numbers are translated', () => {
  assert.equal(translate('Not enough stock: Shirt (available 2)', RU), 'Не хватает на складе: Shirt (доступно 2)');
  assert.equal(translate('Row 4: name is empty', UZ), '4-qator: nomi yo‘q');
});
