import { describe, expect, it } from 'vitest';
import { search } from '../src/search.js';
import type { Entry } from '../src/types.js';

function e(name: string, over: Partial<Entry> = {}): Entry {
  return { name, summary: '', keywords: [], kind: 'cli', inputs: {}, host: 'any', body: '', file: `${name}.md`, ...over };
}

const entries: Entry[] = [
  e('transkripcija', { summary: 'Speech to text', keywords: ['transcribe', 'whisper'], body: 'Runs on GPU.' }),
  e('mail', { summary: 'Read and draft messages', body: 'Uses IMAP.' }),
  e('calendar', { summary: 'Calendar events', body: 'Can send a mail invite. Also mail reminders.' }),
  e('skola', { summary: 'School helper', keywords: ['sola'], body: 'Homework.' }),
  e('deploy', { summary: 'Ship to Cloudflare', keywords: ['publish'], body: 'wrangler deploy' }),
];

describe('search', () => {
  it('finds by keyword', () => {
    expect(search(entries, 'transcribe audio')[0].entry.name).toBe('transkripcija');
  });

  it('name match beats body match', () => {
    const r = search(entries, 'mail');
    expect(r[0].entry.name).toBe('mail');
    expect(r.map((x) => x.entry.name)).toContain('calendar');
    expect(r[0].score).toBeGreaterThan(r[1].score);
  });

  it('case and diacritics insensitive', () => {
    expect(search(entries, 'Šola')[0].entry.name).toBe('skola');
  });

  it('empty query gives nothing', () => {
    expect(search(entries, '')).toEqual([]);
    expect(search(entries, '  !! a ')).toEqual([]);
  });

  it('no matching token gives nothing', () => {
    expect(search(entries, 'zzzzqq')).toEqual([]);
  });

  it('k limits the length', () => {
    expect(search(entries, 'mail calendar', 1)).toHaveLength(1);
  });

  it('invalid k gives nothing', () => {
    for (const k of [0, -1, 1.5, NaN]) expect(search(entries, 'mail', k)).toEqual([]);
  });

  it('ties sort by name', () => {
    const tie = [e('bravo', { summary: 'same' }), e('alpha', { summary: 'same' })];
    expect(search(tie, 'same').map((x) => x.entry.name)).toEqual(['alpha', 'bravo']);
  });

  it('an ASCII query finds an entry with č/š/ž in its summary', () => {
    const r = search([e('x', { summary: 'Čisti šume in žice' }), e('y', { summary: 'other' })], 'cisti sume zice');
    expect(r.map((x) => x.entry.name)).toEqual(['x']);
  });
});
