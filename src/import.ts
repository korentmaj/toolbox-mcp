import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import { INPUT_NAME } from './catalog.js';

/** `source` is the file the item was made from, for messages. */
export type ImportItem = { name: string; markdown: string; source?: string };

const MAX_KEYWORDS = 15;

const STOP_WORDS = new Set(
  (
    'a an the and or but if of to in on at by for from with without as is are was were be been being it its this that these those ' +
    'not no yes can could should would will may might must do does did done have has had you your we our they their them he she his her ' +
    'i me my so than then there here what which who whom whose how why all any each some such only also just more most other into out up ' +
    'over about via per etc use used uses using user users skill skills when whenever asks asked ask says said say wants wanted want ' +
    'needs need like get gets make makes'
  ).split(' '),
);

const byName = (a: ImportItem, b: ImportItem) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const today = () => new Date().toISOString().slice(0, 10);

function toMarkdown(fm: Record<string, unknown>, body: string): string {
  return `---\n${stringify({ ...fm, updated: today() })}---\n\n${body}\n`;
}

function words(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

export function firstSentence(text: string, max = 200): string {
  const t = text.replace(/\s+/g, ' ').trim();
  let end = t.length;
  const re = /[.!?](?=\s|$)/g;
  for (let m = re.exec(t); m; m = re.exec(t)) {
    if (m[0] === '.' && /(?:^|[^\p{L}])(?:e\.g|i\.e|etc)$/iu.test(t.slice(0, m.index))) continue;
    end = m.index + 1;
    break;
  }
  const s = t.slice(0, end);
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > 0 ? cut.slice(0, sp) : cut).replace(/[\s,;:]+$/, '')}…`;
}

function keywordsFor(name: string, description: string): string[] {
  const out: string[] = [];
  for (const w of words(name)) if (!out.includes(w)) out.push(w);
  for (const w of words(description)) {
    if (out.length >= MAX_KEYWORDS) break;
    if (w.length >= 3 && !STOP_WORDS.has(w) && !out.includes(w)) out.push(w);
  }
  return out.slice(0, MAX_KEYWORDS);
}

function unquote(v: string): string {
  const t = v.trim();
  return /^(['"]).*\1$/.test(t) && t.length >= 2 ? t.slice(1, -1) : t;
}

function readSkillMeta(text: string): { name?: string; description?: string } {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  if (lines[0]?.trim() !== '---') return {};
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  const fmLines = end < 0 ? lines.slice(1) : lines.slice(1, end);
  try {
    const fm = parse(fmLines.join('\n'));
    if (fm && typeof fm === 'object' && !Array.isArray(fm)) {
      const f = fm as Record<string, unknown>;
      return {
        name: f.name === undefined || f.name === null ? undefined : String(f.name).trim(),
        description: f.description === undefined || f.description === null ? undefined : String(f.description),
      };
    }
  } catch {
    // fall through to raw line scan
  }
  const raw = (key: string) => {
    const i = fmLines.findIndex((x) => x.startsWith(`${key}:`));
    if (i < 0) return undefined;
    const v = unquote(fmLines[i].slice(key.length + 1));
    if (!/^[>|][+-]?$/.test(v)) return v;
    const block: string[] = [];
    for (const l of fmLines.slice(i + 1)) {
      if (l.trim() !== '' && !/^\s/.test(l)) break;
      block.push(l.trim());
    }
    return block.join(' ').trim();
  };
  return { name: raw('name'), description: raw('description') };
}

export function importSkills(skillsDir: string): ImportItem[] {
  const items: ImportItem[] = [];
  for (const d of readdirSync(skillsDir)) {
    const dir = join(skillsDir, d);
    const file = join(dir, 'SKILL.md');
    try {
      if (!statSync(dir).isDirectory() || !statSync(file).isFile()) continue;
    } catch {
      continue;
    }
    const meta = readSkillMeta(readFileSync(file, 'utf8'));
    const name = meta.name || d;
    const description = (meta.description ?? '').trim();
    const summary = description ? firstSentence(description) : `Skill ${name}`;
    const source = resolve(file);
    items.push({
      name,
      source,
      markdown: toMarkdown(
        { name, summary, keywords: keywordsFor(name, description), kind: 'skill' },
        // The full description keeps the trigger words ("Use when ...") searchable.
        `Source: ${source}\n\nLoad this file and follow it.${description ? `\n\n${description}` : ''}`,
      ),
    });
  }
  return items.sort(byName);
}

const INTERPRETERS: Record<string, string> = {
  '.ps1': 'powershell -File',
  '.py': 'python',
  '.mjs': 'node',
  '.js': 'node',
  '.sh': 'bash',
  '.cmd': 'cmd /c',
  '.bat': 'cmd /c',
};
const TYPES = ['string', 'number', 'boolean'];

type Param = { name: string; type: string; required: boolean; description: string };

function parseParam(rest: string): Param | undefined {
  const tokens = rest.trim().split(/\s+/).filter(Boolean);
  const raw = tokens.shift() ?? '';
  const name = INPUT_NAME.test(raw) ? raw : raw.normalize('NFD').replace(/\p{M}/gu, '');
  if (!INPUT_NAME.test(name)) return undefined;
  let type = 'string';
  let required = false;
  if (tokens[0] && TYPES.includes(tokens[0].toLowerCase())) type = tokens.shift()!.toLowerCase();
  if (tokens[0]?.toLowerCase() === 'required') {
    required = true;
    tokens.shift();
  }
  return { name, type, required, description: tokens.join(' ') };
}

const BLOCKS = [
  { open: '<#', close: '#>', lead: /^#\s?/ },
  { open: '/*', close: '*/', lead: /^\*+\s?/ },
  { open: '"""', close: '"""', lead: /^/ },
];

/** Comment lines at the top of a script: line comments, block comments and Python docstrings. */
function readHeader(text: string): string[] {
  const out: string[] = [];
  let block: (typeof BLOCKS)[number] | undefined;
  for (const [i, line] of text.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    let t = line.trim();
    if (!block) {
      if (t === '' || (i === 0 && t.startsWith('#!')) || /^@echo\s+off$/i.test(t)) continue;
      block = BLOCKS.find((b) => t.startsWith(b.open));
      if (!block) {
        const m = /^(?:#|\/\/|REM(?=\s|$)|::)\s?(.*)$/i.exec(t);
        if (!m) break;
        out.push(m[1]);
        continue;
      }
      t = t.slice(block.open.length);
    }
    const end = t.indexOf(block.close);
    const inner = (end < 0 ? t : t.slice(0, end)).replace(block.lead, '').trim();
    if (inner) out.push(inner);
    if (end < 0) continue;
    const rest = t.slice(end + block.close.length).trim();
    block = undefined;
    if (rest) break; // code on the closing line ends the header
  }
  return out;
}

/** Scripts with a `Description:` header as items, and the number of scripts without one. */
export function importScripts(scriptsDir: string): { items: ImportItem[]; withoutDescription: number } {
  const items: ImportItem[] = [];
  let withoutDescription = 0;
  for (const f of readdirSync(scriptsDir)) {
    const file = join(scriptsDir, f);
    const ext = extname(f).toLowerCase();
    const interp = INTERPRETERS[ext];
    try {
      if (!interp || !statSync(file).isFile()) continue;
    } catch {
      continue;
    }
    let description = '';
    const params: Param[] = [];
    for (const l of readHeader(readFileSync(file, 'utf8'))) {
      const d = /^\s*Description:\s*(.*)$/i.exec(l);
      if (d) {
        if (!description) description = d[1].trim();
        continue;
      }
      const p = /^\s*Param:\s*(.*)$/i.exec(l);
      const param = p && parseParam(p[1]);
      if (param && !params.some((x) => x.name === param.name)) params.push(param);
    }
    if (!description) {
      withoutDescription++;
      continue;
    }
    const name = basename(f, extname(f));
    const abs = resolve(file);
    const run = `${interp} "${abs}"${params.map((p) => (p.type === 'string' ? ` "{${p.name}}"` : ` {${p.name}}`)).join('')}`;
    const inputs: Record<string, unknown> = {};
    for (const p of params) {
      inputs[p.name] = {
        type: p.type,
        ...(p.required ? { required: true } : {}),
        ...(p.description ? { description: p.description } : {}),
      };
    }
    items.push({
      name,
      source: abs,
      markdown: toMarkdown(
        { name, summary: firstSentence(description), keywords: keywordsFor(name, description), kind: 'script', run, ...(params.length ? { inputs } : {}) },
        description,
      ),
    });
  }
  return { items: items.sort(byName), withoutDescription };
}

/** An item not written because an earlier item of the same run maps to the same file. */
export type NameClash = { file: string; source: string; keptBy: string };

export function writeEntries(
  items: ImportItem[],
  catalogDir: string,
  overwrite: boolean,
): { written: string[]; skipped: string[]; clashes: NameClash[] } {
  const toolsDir = join(catalogDir, 'tools');
  mkdirSync(toolsDir, { recursive: true });
  const written: string[] = [];
  const skipped: string[] = [];
  const clashes: NameClash[] = [];
  // Lower-case keys: on Windows and macOS `Foo.md` and `foo.md` are one file.
  const claimed = new Map<string, { file: string; source: string }>();
  for (const it of items) {
    const file = join(toolsDir, `${it.name.replace(/[^A-Za-z0-9_.-]/g, '-')}.md`);
    const source = it.source ?? it.name;
    const first = claimed.get(file.toLowerCase());
    if (first) {
      clashes.push({ file: first.file, source, keptBy: first.source });
      continue;
    }
    claimed.set(file.toLowerCase(), { file, source });
    if (!overwrite && existsSync(file)) {
      skipped.push(file);
      continue;
    }
    writeFileSync(file, it.markdown);
    written.push(file);
  }
  return { written, skipped, clashes };
}
