import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { KINDS, type Catalog, type Entry, type InputSpec, type Kind, type LoadError } from './types.js';

/** Valid input names: what clients accept as a schema property and `run` can use as a placeholder. */
export const INPUT_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const INPUT_TYPES = ['string', 'number', 'boolean'];

function str(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v);
}

function splitFrontmatter(text: string): { yaml: string; body: string } {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  if (lines[0].trim() !== '---') throw new Error('missing frontmatter');
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (end < 0) throw new Error('unterminated frontmatter');
  return { yaml: lines.slice(1, end).join('\n'), body: lines.slice(end + 1).join('\n').trim() };
}

function parseInputs(raw: unknown): Record<string, InputSpec> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('inputs must be a map');
  const out: Record<string, InputSpec> = {};
  for (const [key, v] of Object.entries(raw)) {
    if (!INPUT_NAME.test(key)) throw new Error(`input "${key}" has an invalid name (use 1-64 of A-Z a-z 0-9 _ . -)`);
    if (v !== null && v !== undefined && (typeof v !== 'object' || Array.isArray(v))) throw new Error(`input "${key}" must be a map`);
    const spec = (v ?? {}) as Record<string, unknown>;
    const type = spec.type === undefined ? 'string' : spec.type;
    if (typeof type !== 'string' || !INPUT_TYPES.includes(type)) throw new Error(`input "${key}" has invalid type`);
    const input: InputSpec = { type: type as InputSpec['type'] };
    if (spec.required !== undefined) {
      if (typeof spec.required !== 'boolean') throw new Error(`input "${key}" has non-boolean required`);
      input.required = spec.required;
    }
    if (spec.description !== undefined) input.description = String(spec.description);
    out[key] = input;
  }
  return out;
}

function parseEntry(file: string): Entry {
  const { yaml, body } = splitFrontmatter(readFileSync(file, 'utf8'));
  const fm = parse(yaml);
  if (!fm || typeof fm !== 'object' || Array.isArray(fm)) throw new Error('frontmatter is not a map');
  const name = str(fm.name)?.trim();
  if (!name) throw new Error('missing required field: name');
  const summary = str(fm.summary)?.trim();
  if (!summary) throw new Error('missing required field: summary');
  const kind = str(fm.kind);
  if (!kind) throw new Error('missing required field: kind');
  if (!(KINDS as readonly string[]).includes(kind)) throw new Error(`invalid kind "${kind}" (expected ${KINDS.join(' | ')})`);
  const kw = fm.keywords;
  const kwList = kw === undefined || kw === null ? [] : Array.isArray(kw) ? kw : [kw];
  if (kwList.some((k) => k === null || typeof k === 'object')) throw new Error('keywords must be plain strings or numbers');
  const entry: Entry = {
    name,
    summary,
    keywords: kwList.map(String),
    kind: kind as Kind,
    inputs: parseInputs(fm.inputs),
    host: str(fm.host) ?? 'any',
    body,
    file,
  };
  const run = str(fm.run);
  if (run !== undefined) entry.run = run;
  const owner = str(fm.owner);
  if (owner !== undefined) entry.owner = owner;
  const updated = str(fm.updated);
  if (updated !== undefined) entry.updated = updated;
  return entry;
}

/** Prefix of the LoadError message for a catalog directory that exists but cannot be read. */
export const READ_FAILED = 'cannot read catalog dir';

/** Cheap fingerprint of the catalog folder: file names, mtimes and sizes. A missing folder has its own. */
export function catalogSignature(dir: string): string {
  const toolsDir = join(dir, 'tools');
  try {
    const files = readdirSync(toolsDir).filter((f) => f.toLowerCase().endsWith('.md')).sort();
    return JSON.stringify(
      files.map((f) => {
        const s = statSync(join(toolsDir, f), { throwIfNoEntry: false });
        return s ? [f, s.mtimeMs, s.size] : [f];
      }),
    );
  } catch (e) {
    return `unreadable: ${(e as NodeJS.ErrnoException).code ?? String(e)}`;
  }
}

export function loadCatalog(dir: string): Catalog {
  const toolsDir = join(dir, 'tools');
  let files: string[];
  try {
    if (!existsSync(toolsDir) || !statSync(toolsDir).isDirectory()) {
      return { dir, entries: [], errors: [{ file: toolsDir, message: `catalog dir not found: ${toolsDir}` }] };
    }
    files = readdirSync(toolsDir)
      .filter((f) => f.toLowerCase().endsWith('.md'))
      .sort()
      .map((f) => join(toolsDir, f));
  } catch (e) {
    return { dir, entries: [], errors: [{ file: toolsDir, message: `${READ_FAILED} ${toolsDir}: ${e instanceof Error ? e.message : String(e)}` }] };
  }
  const entries: Entry[] = [];
  const errors: LoadError[] = [];
  const seen = new Map<string, string>();
  for (const file of files) {
    try {
      const entry = parseEntry(file);
      const first = seen.get(entry.name);
      if (first) {
        errors.push({ file, message: `duplicate name "${entry.name}" (already defined in ${first})` });
        continue;
      }
      seen.set(entry.name, file);
      entries.push(entry);
    } catch (e) {
      errors.push({ file, message: e instanceof Error ? e.message : String(e) });
    }
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { dir, entries, errors };
}
