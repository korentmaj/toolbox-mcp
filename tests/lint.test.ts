import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lint } from '../src/lint.js';
import type { Catalog, Entry } from '../src/types.js';

const today = new Date('2026-12-17T12:00:00Z');
const entry = (o: Partial<Entry> = {}): Entry => ({
  name: 't', summary: 's', keywords: ['k'], kind: 'cli', inputs: {}, host: 'any', updated: '2026-12-01', body: '', file: 'tools/t.md', ...o,
});
const cat = (entries: Entry[], errors: Catalog['errors'] = []): Catalog => ({ dir: 'd', entries, errors });
const run = (entries: Entry[], errors: Catalog['errors'] = []) => lint(cat(entries, errors), { today });
const msgs = (r: ReturnType<typeof run>, level: string) => r.filter((x) => x.level === level).map((x) => x.message);

describe('lint', () => {
  it('clean entry gives nothing', () => {
    expect(run([entry({ run: 'x {a}', inputs: { a: { type: 'string' } } })])).toEqual([]);
  });

  it('load errors come back as error', () => {
    const r = run([], [{ file: 'tools/bad.md', message: 'duplicate name "x"' }]);
    expect(r).toEqual([{ file: 'tools/bad.md', level: 'error', message: 'duplicate name "x"' }]);
  });

  it('sanitized tool name collision is an error', () => {
    const r = run([entry({ name: 'a b', file: 'tools/1.md' }), entry({ name: 'a.b', file: 'tools/2.md' })]);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ file: 'tools/2.md', level: 'error' });
    expect(r[0].message).toContain('tb_');
  });

  it('placeholder without input is an error; non-placeholders are ignored', () => {
    const r = run([entry({ run: 'go {x} ${HOME} @{a=1} {a: 1} {} {y z}' })]);
    expect(msgs(r, 'error')).toHaveLength(1);
    expect(msgs(r, 'error')[0]).toContain('{x}');
  });

  it('uses the same placeholder rule as render', () => {
    expect(run([entry({ run: 'curl -w "%{http_code}" {a.b}', inputs: { 'a.b': { type: 'string' } } })])).toEqual([]);
    expect(msgs(run([entry({ run: 'go {c.d}' })]), 'error')).toHaveLength(1);
  });

  it('declared input never used in run is a warn', () => {
    const r = run([entry({ run: 'go', inputs: { unused: { type: 'string' } } })]);
    expect(msgs(r, 'warn')).toHaveLength(1);
    expect(msgs(r, 'warn')[0]).toContain('unused');
    expect(msgs(run([entry({ inputs: { u: { type: 'string' } } })]), 'warn')).toHaveLength(1);
  });

  it('stale and missing updated warn; invalid date warns once', () => {
    expect(msgs(run([entry({ updated: '2026-06-01' })]), 'warn')).toHaveLength(1);
    expect(msgs(run([entry({ updated: '2026-10-01' })]), 'warn')).toEqual([]);
    expect(msgs(run([entry({ updated: undefined })]), 'warn')).toHaveLength(1);
    const bad = run([entry({ updated: 'someday' }), entry({ name: 'u', file: 'tools/u.md', updated: '2026-02-31' })]);
    expect(msgs(bad, 'warn')).toHaveLength(2);
    expect(msgs(bad, 'warn')[0]).toContain('not a valid date');
  });

  it('maxAgeDays option', () => {
    const r = lint(cat([entry({ updated: '2026-12-01' })]), { today, maxAgeDays: 10 });
    expect(r).toHaveLength(1);
  });

  it('empty keywords warn', () => {
    expect(msgs(run([entry({ keywords: [] })]), 'warn')).toHaveLength(1);
  });

  it('skill with missing Source path is an error, existing is fine', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-lint-'));
    try {
      const ok = join(dir, 'SKILL.md');
      writeFileSync(ok, 'x');
      expect(run([entry({ kind: 'skill', body: `Source: ${ok}\nmore` })])).toEqual([]);
      const r = run([entry({ kind: 'skill', body: `Source: ${join(dir, 'nope.md')}\nmore` })]);
      expect(msgs(r, 'error')).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('dead paths in run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-dead-'));
    mkdirSync(join(dir, 'with space'));
    const real = join(dir, 'with space', 'a.py');
    writeFileSync(real, '');
    const missing = join(dir, 'gone', 'b.py');
    const fwd = (p: string) => p.replace(/\\/g, '/');
    const win = process.platform === 'win32';

    it('missing quoted and unquoted absolute paths warn, existing ones do not', () => {
      expect(run([entry({ run: `python "${real}"` })])).toEqual([]);
      expect(msgs(run([entry({ run: `python "${missing}"` })]), 'warn')).toHaveLength(1);
      expect(msgs(run([entry({ run: `python ${missing}` })]), 'warn')).toHaveLength(1);
      expect(msgs(run([entry({ run: `python ${fwd(missing)}` })]), 'warn')).toHaveLength(1);
    });

    it('only for cli/script on host any or pc', () => {
      for (const o of [{ kind: 'system' as const }, { host: 'server' }]) {
        expect(run([entry({ run: `python ${missing}`, ...o })])).toEqual([]);
      }
      expect(msgs(run([entry({ kind: 'script', host: 'pc', run: `python ${missing}` })]), 'warn')).toHaveLength(1);
    });

    it('skips placeholders, urls, switches, relative paths', () => {
      const base = win ? 'C:\\nope' : '/nope';
      expect(run([entry({ run: `x ${base}/{name}.txt`, inputs: { name: { type: 'string' } } })])).toEqual([]);
      expect(run([entry({ run: 'curl https://example.com/a/b http://h/x /x /c dir\\file.txt ./rel/p' })])).toEqual([]);
    });

    it('checks only the platform own path style', () => {
      const other = win ? '/nope/dir/file' : 'C:\\nope\\dir\\file';
      expect(run([entry({ run: `x ${other}` })])).toEqual([]);
      const own = win ? 'C:\\nope\\dir\\file' : '/nope/dir/file';
      expect(msgs(run([entry({ run: `x ${own}` })]), 'warn')).toHaveLength(1);
    });
  });

  it('placeholder lookup ignores Object.prototype names', () => {
    const r = run([entry({ run: 'x {constructor}' })]);
    expect(msgs(r, 'error')).toEqual(['run uses {constructor} but "constructor" is not a declared input']);
  });

  it('dead-path check skips globs and quoted file plus arguments', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-glob-'));
    const real = join(dir, 'real.py');
    writeFileSync(real, '');
    const win = process.platform === 'win32';
    const base = win ? 'C:\\nope' : '/nope';
    expect(run([entry({ run: `ls ${base}/*.txt ${base}/a?.txt` })])).toEqual([]);
    expect(run([entry({ run: `sh -c "${real} --flag value"` })])).toEqual([]);
    expect(msgs(run([entry({ run: `sh -c "${join(dir, 'gone.py')} --flag"` })]), 'warn')).toHaveLength(1);
    rmSync(dir, { recursive: true, force: true });
  });

  it('orders errors first, then warns, each by file', () => {
    const r = run([
      entry({ name: 'a', file: 'tools/a.md', keywords: [] }),
      entry({ name: 'b', file: 'tools/b.md', run: '{q}' }),
      entry({ name: 'c', file: 'tools/c.md', keywords: [] }),
    ], [{ file: 'tools/z.md', message: 'boom' }]);
    expect(r.map((x) => `${x.level}:${x.file}`)).toEqual([
      'error:tools/b.md', 'error:tools/z.md', 'warn:tools/a.md', 'warn:tools/c.md',
    ]);
  });
});
