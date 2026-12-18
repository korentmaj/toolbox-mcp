import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadCatalog } from '../src/catalog.js';
import { search } from '../src/search.js';
import { firstSentence, importScripts, importSkills, writeEntries } from '../src/import.js';

const PDF_DESCRIPTION = 'Fill and merge PDF files, e.g. forms and contracts. Use when the user asks to split a PDF or extract pages.';
const fx = (...p: string[]) => join(import.meta.dirname, 'fixtures', ...p);

function roundTrip(items: { name: string; markdown: string }[]) {
  const dir = mkdtempSync(join(tmpdir(), 'tb-imp-'));
  try {
    writeEntries(items, dir, false);
    return loadCatalog(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('importSkills', () => {
  const items = importSkills(fx('skills'));
  const cat = roundTrip(items);

  it('imports skill folders sorted, skipping folders without SKILL.md (also nested)', () => {
    expect(items.map((i) => i.name)).toEqual(['broken-yaml', 'no-desc', 'pdf-tools']);
    expect(cat.errors).toEqual([]);
  });

  it('builds summary, keywords and body', () => {
    const e = cat.entries.find((x) => x.name === 'pdf-tools')!;
    expect(e.kind).toBe('skill');
    expect(e.summary).toBe('Fill and merge PDF files, e.g. forms and contracts.');
    expect(e.keywords.slice(0, 2)).toEqual(['pdf', 'tools']);
    expect(e.keywords).toContain('split');
    expect(e.keywords).not.toContain('use');
    expect(e.keywords.length).toBeLessThanOrEqual(15);
    expect(e.body).toBe(`Source: ${resolve(fx('skills', 'pdf-tools', 'SKILL.md'))}\n\nLoad this file and follow it.\n\n${PDF_DESCRIPTION}`);
    expect(e.updated).toBe(new Date().toISOString().slice(0, 10));
  });

  it('survives unquoted colon in description and missing description', () => {
    expect(cat.entries.find((x) => x.name === 'broken-yaml')!.summary).toBe('Does things: really useful ones.');
    expect(cat.entries.find((x) => x.name === 'no-desc')!.summary).toBe('Skill no-desc');
  });

  it('handles CRLF block scalar descriptions and falls back to folder name', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-sk-'));
    try {
      mkdirSync(join(dir, 'folder-name'));
      writeFileSync(
        join(dir, 'folder-name', 'SKILL.md'),
        '---\r\ndescription: >\r\n  Čisti podatke. Second\r\n  sentence here.\r\n---\r\nBody\r\n',
      );
      const [it0] = importSkills(dir);
      expect(it0.name).toBe('folder-name');
      const e = roundTrip([it0]).entries[0];
      expect(e.summary).toBe('Čisti podatke.');
      expect(e.keywords).toContain('čisti');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('firstSentence', () => {
  it('skips abbreviations and cuts long text on a word boundary', () => {
    expect(firstSentence('Use tools, i.e. many, etc. and more. Next.')).toBe('Use tools, i.e. many, etc. and more.');
    expect(firstSentence('No end')).toBe('No end');
    const s = firstSentence('word '.repeat(100));
    expect(s.length).toBeLessThanOrEqual(200);
    expect(s.endsWith('word…')).toBe(true);
  });
});

describe('importScripts', () => {
  const { items } = importScripts(fx('scripts'));
  const cat = roundTrip(items);
  const get = (n: string) => cat.entries.find((e) => e.name === n)!;

  it('skips scripts without a top Description', () => {
    expect(items.map((i) => i.name)).toEqual(['backup', 'clean', 'hello', 'notes', 'win']);
    expect(cat.errors).toEqual([]);
  });

  it('parses params and run line', () => {
    const b = get('backup');
    expect(b.kind).toBe('script');
    expect(b.summary).toBe('Back up a folder.');
    expect(b.inputs).toEqual({
      source: { type: 'string', required: true, description: 'Folder to back up' },
      keep: { type: 'number', description: 'How many copies to keep' },
    });
    expect(b.run).toBe(`powershell -File "${resolve(fx('scripts', 'backup.ps1'))}" "{source}" {keep}`);
  });

  it('treats unknown type as string kept in description; supports other extensions', () => {
    const n = get('notes');
    expect(n.summary).toBe('Sort notes: by date');
    expect(n.inputs.label).toEqual({ type: 'string', description: 'sometype Free label' });
    expect(n.inputs.dry).toEqual({ type: 'boolean', required: true, description: 'Only print' });
    expect(n.run).toBe(`python "${resolve(fx('scripts', 'notes.py'))}" {dry} "{label}"`);
    expect(get('hello').run).toBe(`node "${resolve(fx('scripts', 'hello.mjs'))}"`);
    expect(get('clean').run).toBe(`bash "${resolve(fx('scripts', 'clean.sh'))}"`);
    expect(get('win').run).toBe(`cmd /c "${resolve(fx('scripts', 'win.cmd'))}" "{target}"`);
    expect(get('win').inputs.target.required).toBe(true);
  });
});

describe('import fixes', () => {
  it('script entries get keywords and a short summary; body keeps the full description', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-sc-'));
    try {
      const long = 'Compress images for the web. ' + 'More detail here. '.repeat(20);
      writeFileSync(join(dir, 'img-shrink.py'), `# Description: ${long.trim()}\n`);
      const entry = roundTrip(importScripts(dir).items).entries[0];
      expect(entry.keywords.slice(0, 2)).toEqual(['img', 'shrink']);
      expect(entry.keywords).toContain('compress');
      expect(entry.keywords).not.toContain('the');
      expect(entry.summary).toBe('Compress images for the web.');
      expect(entry.body).toBe(long.trim());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('raw fallback reads folded and literal descriptions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-sk-'));
    try {
      for (const [d, ind] of [['a', '>'], ['b', '|']]) {
        mkdirSync(join(dir, d));
        writeFileSync(join(dir, d, 'SKILL.md'), `---\nname: ${d}\ndescription: ${ind}\n  Does things: really useful.\n  Second line.\nother: a: b\n---\n`);
      }
      const [a, b] = roundTrip(importSkills(dir)).entries;
      expect(a.summary).toBe('Does things: really useful.');
      expect(b.summary).toBe('Does things: really useful.');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('two items mapping to the same file: second is a clash, also with overwrite', () => {
    for (const overwrite of [false, true]) {
      const dir = mkdtempSync(join(tmpdir(), 'tb-w-'));
      try {
        const r = writeEntries([{ name: 'a b', markdown: 'one' }, { name: 'a/b', markdown: 'two' }], dir, overwrite);
        const file = join(dir, 'tools', 'a-b.md');
        expect(r).toEqual({ written: [file], skipped: [], clashes: [{ file, source: 'a/b', keptBy: 'a b' }] });
        expect(readFileSync(file, 'utf8')).toBe('one');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});

describe('writeEntries', () => {
  it('writes under tools/, sanitizes file names, keeps tricky descriptions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-w-'));
    try {
      const md = '---\nname: x\nsummary: s\nkind: cli\n---\n\nB\n';
      const r = writeEntries([{ name: 'my tool/ž', markdown: md }], dir, false);
      expect(r.written).toEqual([join(dir, 'tools', 'my-tool--.md')]);
      expect(existsSync(r.written[0])).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves existing files unless overwrite', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-w-'));
    try {
      const a = { name: 'a', markdown: 'one' };
      writeEntries([a], dir, false);
      const file = join(dir, 'tools', 'a.md');
      const r = writeEntries([{ name: 'a', markdown: 'two' }], dir, false);
      expect(r).toEqual({ written: [], skipped: [file], clashes: [] });
      expect(readFileSync(file, 'utf8')).toBe('one');
      expect(writeEntries([{ name: 'a', markdown: 'two' }], dir, true).written).toEqual([file]);
      expect(readFileSync(file, 'utf8')).toBe('two');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('frontmatter survives colons, quotes and # in descriptions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-sk-'));
    try {
      mkdirSync(join(dir, 's'));
      writeFileSync(join(dir, 's', 'SKILL.md'), '---\nname: s\ndescription: "Say \\"hi\\" # now: ok"\n---\n');
      expect(roundTrip(importSkills(dir)).entries[0].summary).toBe('Say "hi" # now: ok');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('trigger text', () => {
  const withDir = (fn: (dir: string) => void) => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-tr-'));
    try {
      fn(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const skill = (dir: string, name: string, description: string) => {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n`);
  };

  it('a query with words from after the first sentence finds the skill at rank 1', () => {
    withDir((dir) => {
      const filler = 'Covers alpha, bravo, charlie, delta, echo, foxtrot, golf, hotel, india, juliett, kilo, lima, mike, november, oscar.';
      skill(dir, 'sound-notes', `Turns recordings into text. ${filler} Use when the person says "zapiši sestanek" or wants minutes.`);
      skill(dir, 'table-maker', 'Builds tables from raw data. Use when a report needs columns.');
      skill(dir, 'photo-crop', 'Crops photos. Use when a picture is too wide.');
      const entries = roundTrip(importSkills(dir)).entries;
      expect(entries.find((e) => e.name === 'sound-notes')!.keywords).toHaveLength(15);
      for (const q of ['zapisi sestanek', 'minutes']) expect(search(entries, q)[0]?.entry.name).toBe('sound-notes');
    });
  });

  it('the body of a skill without a description is only the pointer', () => {
    const e = roundTrip(importSkills(fx('skills'))).entries.find((x) => x.name === 'no-desc')!;
    expect(e.body.endsWith('\n\nLoad this file and follow it.')).toBe(true);
  });
});

describe('script headers', () => {
  const importFiles = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-hd-'));
    try {
      for (const [f, c] of Object.entries(files)) writeFileSync(join(dir, f), c);
      const r = importScripts(dir);
      return { ...r, catalog: roundTrip(r.items) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('reads block comments and Python docstrings', () => {
    const { catalog, withoutDescription } = importFiles({
      'a.js': '#!/usr/bin/env node\n/**\n * Description: Star block.\n * Param: src string required Input file\n */\n// Param: late string After the block\n',
      'b.mjs': '/* Description: One line. */\nconst x = 1;\n',
      'c.py': '#!/usr/bin/env python3\n"""\nDescription: Doc string.\n\nParam: n number required Count"""\nimport os\n# Param: no string Not in the header\n',
      'd.py': '"""Description: Short doc."""\n',
      'e.js': '/* Description: Inline. */ run();\n// Param: no string Not in the header\n',
      'f.ps1': '<#\nDescription: Closed on a text line.\nParam: p string Path #>\nGet-Item x\n# Param: no string Not in the header\n',
    });
    expect(catalog.errors).toEqual([]);
    expect(catalog.entries.map((e) => [e.name, e.summary, Object.keys(e.inputs)])).toEqual([
      ['a', 'Star block.', ['src', 'late']],
      ['b', 'One line.', []],
      ['c', 'Doc string.', ['n']],
      ['d', 'Short doc.', []],
      ['e', 'Inline.', []],
      ['f', 'Closed on a text line.', ['p']],
    ]);
    expect(catalog.entries[0].inputs.src).toEqual({ type: 'string', required: true, description: 'Input file' });
    expect(withoutDescription).toBe(0);
  });

  it('counts scripts without a Description', () => {
    const r = importFiles({ 'a.py': 'import os\n', 'b.sh': '# nothing\n', 'c.sh': '# Description: Yes.\n', 'readme.txt': 'x' });
    expect(r.items).toHaveLength(1);
    expect(r.withoutDescription).toBe(2);
  });

  it('transliterates param names, skips names that stay invalid or repeat', () => {
    const { catalog } = importFiles({
      'a.sh': '# Description: Params.\n# Param: številka number required How many\n# Param: a/b string Bad\n# Param: <x> string Bad\n# Param: stevilka string Again\n# Param: ok.name string Fine\n',
    });
    expect(catalog.errors).toEqual([]);
    expect(catalog.entries[0].inputs).toEqual({
      stevilka: { type: 'number', required: true, description: 'How many' },
      'ok.name': { type: 'string', description: 'Fine' },
    });
    expect(catalog.entries[0].run).toMatch(/ \{stevilka\} "\{ok\.name\}"$/);
  });

  it('names that differ only in case clash and the first file is kept', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-case-'));
    try {
      writeFileSync(join(dir, 'Foo.ps1'), '# Description: First.\n');
      writeFileSync(join(dir, 'foo.py'), '# Description: Second.\n');
      const r = writeEntries(importScripts(dir).items, join(dir, 'cat'), true);
      const file = join(dir, 'cat', 'tools', 'Foo.md');
      expect(r.written).toEqual([file]);
      expect(r.clashes).toEqual([{ file, source: resolve(dir, 'foo.py'), keptBy: resolve(dir, 'Foo.ps1') }]);
      expect(readFileSync(file, 'utf8')).toContain('First.');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
