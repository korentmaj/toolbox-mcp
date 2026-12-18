import type { Entry } from './types.js';

const K1 = 1.2;
const B = 0.75;

export function tokenize(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
}

function docTokens(entry: Entry): string[] {
  const out: string[] = [];
  const add = (text: string, weight: number) => {
    const toks = tokenize(text);
    for (let i = 0; i < weight; i++) out.push(...toks);
  };
  add(entry.name, 3);
  add(entry.keywords.join(' '), 2);
  add(entry.summary, 2);
  add(entry.body, 1);
  return out;
}

export function search(entries: Entry[], query: string, k = 5): { entry: Entry; score: number }[] {
  if (!Number.isInteger(k) || k < 1) return [];
  const terms = [...new Set(tokenize(query))];
  if (terms.length === 0 || entries.length === 0) return [];

  const docs = entries.map((entry) => {
    const tf = new Map<string, number>();
    const toks = docTokens(entry);
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
    return { entry, tf, len: toks.length };
  });
  const n = docs.length;
  const avgLen = docs.reduce((s, d) => s + d.len, 0) / n || 1;

  const idfs = new Map<string, number>();
  for (const term of terms) {
    const df = docs.filter((d) => d.tf.has(term)).length;
    idfs.set(term, Math.log(1 + (n - df + 0.5) / (df + 0.5)));
  }

  const scored = docs.map(({ entry, tf, len }) => {
    let score = 0;
    for (const term of terms) {
      const f = tf.get(term);
      if (!f) continue;
      const idf = idfs.get(term)!;
      score += (idf * f * (K1 + 1)) / (f + K1 * (1 - B + (B * len) / avgLen));
    }
    return { entry, score };
  });

  return scored
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || (a.entry.name < b.entry.name ? -1 : a.entry.name > b.entry.name ? 1 : 0))
    .slice(0, k);
}
