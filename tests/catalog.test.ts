import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCatalog } from '../src/catalog.js';

const fx = (n: string) => join(import.meta.dirname, 'fixtures', 'catalog', n);

describe('loadCatalog', () => {
  it('loads entries', () => {
    const c = loadCatalog(fx('basic'));
    expect(c.errors).toEqual([]);
    expect(c.entries.map((e) => e.name)).toEqual(['a-tool', 'b-tool']);
    const [a, b] = c.entries;
    expect(Array.isArray(a.keywords)).toBe(true);
    expect(a.keywords).toEqual([]);
    expect(b.keywords).toEqual(['beta', 'two']);
    expect(a.inputs.target).toEqual({ type: 'string', required: true });
    expect(b.inputs).toEqual({});
    expect(b.host).toBe('any');
    expect(a.host).toBe('laptop');
    expect(a.body).toBe('Body of A.\n\nMore A.');
    expect(b.run).toBe('b --go');
  });

  it('reads CRLF files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-crlf-'));
    try {
      mkdirSync(join(dir, 'tools'));
      for (const f of ['a-tool', 'b-tool']) {
        const lf = readFileSync(join(fx('basic'), 'tools', f + '.md'), 'utf8').replace(/\r\n/g, '\n');
        writeFileSync(join(dir, 'tools', f + '.md'), lf.replace(/\n/g, '\r\n'));
      }
      const crlf = loadCatalog(dir);
      const lf = loadCatalog(fx('basic'));
      expect(readFileSync(join(dir, 'tools', 'a-tool.md'), 'utf8')).toContain('\r\n');
      expect(crlf.errors).toEqual([]);
      expect(crlf.entries.map((e) => ({ ...e, file: '' }))).toEqual(lf.entries.map((e) => ({ ...e, file: '' })));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('skips broken file and reports it', () => {
    const c = loadCatalog(fx('broken'));
    expect(c.entries.map((e) => e.name)).toEqual(['good']);
    expect(c.errors).toHaveLength(2);
    expect(c.errors.map((e) => e.file).sort()).toEqual([
      join(fx('broken'), 'tools', 'bad-yaml.md'),
      join(fx('broken'), 'tools', 'no-name.md'),
    ]);
    expect(c.errors.find((e) => e.file.endsWith('no-name.md'))!.message).toMatch(/name/);
  });

  it('duplicate names', () => {
    const c = loadCatalog(fx('dup'));
    expect(c.entries).toHaveLength(1);
    expect(c.entries[0].file.endsWith('a.md')).toBe(true);
    expect(c.errors).toHaveLength(1);
    expect(c.errors[0].message).toMatch(/duplicate/);
  });

  describe('invalid frontmatter becomes a load error', () => {
    const load = (fm: string) => {
      const dir = mkdtempSync(join(tmpdir(), 'tb-bad-'));
      try {
        mkdirSync(join(dir, 'tools'));
        writeFileSync(join(dir, 'tools', 'x.md'), `---\nname: x\nsummary: s\n${/^kind:/m.test(fm) ? '' : 'kind: cli\n'}${fm}\n---\n`);
        return loadCatalog(dir);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    it.each([
      ['invalid kind', 'kind: bogus', /invalid kind/],
      ['bad input type', 'inputs:\n  q:\n    type: date', /invalid type/],
      ['input spec not a map', 'inputs:\n  q: just text', /input "q"/],
      ['input spec a list', 'inputs:\n  q: [a]', /input "q"/],
      ['required not boolean', 'inputs:\n  q:\n    required: yes please', /required/],
      ['input name with a space', 'inputs:\n  "a b": {type: string}', /input "a b".*name/],
      ['input name with a diacritic', 'inputs:\n  številka:', /input "številka".*name/],
      ['input name too long', `inputs:\n  ${'x'.repeat(65)}:`, /name/],
      ['keyword not scalar', 'keywords:\n  - a\n  - {b: c}', /keyword/],
      ['keywords a map', 'keywords:\n  a: b', /keyword/],
    ])('%s', (_n, fm, re) => {
      const c = load(fm);
      expect(c.entries).toEqual([]);
      expect(c.errors).toHaveLength(1);
      expect(c.errors[0].message).toMatch(re);
    });
    it('null input spec stays allowed', () => {
      const c = load('inputs:\n  query:');
      expect(c.errors).toEqual([]);
      expect(c.entries[0].inputs).toEqual({ query: { type: 'string' } });
    });
  });

  it('missing dir', () => {
    const c = loadCatalog('nope');
    expect(c.entries).toEqual([]);
    expect(c.errors).toHaveLength(1);
    expect(c.errors[0].message).toMatch(/catalog dir not found/);
  });
});
