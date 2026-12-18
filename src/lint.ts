import { existsSync } from 'node:fs';
import { PLACEHOLDER } from './render.js';
import { toolNameCollisions } from './server.js';
import type { Catalog, Entry } from './types.js';

export type LintIssue = { file: string; level: 'error' | 'warn'; message: string };

const DAY_MS = 86_400_000;
const WIN = process.platform === 'win32';

function validDate(s: string): Date | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(s);
  if (!m) return undefined;
  const d = new Date(s.length === 10 ? `${s}T00:00:00Z` : s);
  if (Number.isNaN(d.getTime())) return undefined;
  const back = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return back.getUTCMonth() === +m[2] - 1 && back.getUTCDate() === +m[3] ? d : undefined;
}

/** Absolute path candidates of this platform's style found in a `run` line. */
function absolutePaths(run: string): string[] {
  const parts: string[] = [];
  const rest = run.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => {
    parts.push((a ?? b).trim());
    return ' ';
  });
  parts.push(...rest.split(/\s+/));
  const out: string[] = [];
  for (const part of parts) {
    const tail = part.replace(/^[^=]*=(?=[A-Za-z]:[\\/]|\/)/, '');
    const p = tail.replace(/[,;)]+$/, '');
    if (WIN ? !/^[A-Za-z]:[\\/]/.test(p) : !/^\/(?!\/)/.test(p)) continue;
    if (/^\/[A-Za-z?]$/.test(p) || /:\/\//.test(p) || /\{[^}]*\}/.test(p) || /[*?]/.test(p)) continue;
    out.push(p);
  }
  return out;
}

/** A path exists, or a whitespace-delimited prefix of it does (a quoted file followed by arguments). */
function pathExists(p: string): boolean {
  if (existsSync(p)) return true;
  for (const m of p.matchAll(/\s+/g)) if (m.index > 0 && existsSync(p.slice(0, m.index))) return true;
  return false;
}

function checkEntry(e: Entry, today: Date, maxAgeDays: number, out: LintIssue[]): void {
  const add = (level: 'error' | 'warn', message: string) => out.push({ file: e.file, level, message });
  const used = new Set(e.run ? [...e.run.matchAll(PLACEHOLDER)].map((m) => m[1]) : []);
  for (const p of used) if (!Object.hasOwn(e.inputs, p)) add('error', `run uses {${p}} but "${p}" is not a declared input`);
  for (const k of Object.keys(e.inputs)) if (!used.has(k)) add('warn', `input "${k}" is never used in run`);

  if (!e.updated) add('warn', 'missing updated date');
  else {
    const d = validDate(e.updated);
    if (!d) add('warn', `updated "${e.updated}" is not a valid date`);
    else if ((today.getTime() - d.getTime()) / DAY_MS > maxAgeDays) add('warn', `updated ${e.updated} is older than ${maxAgeDays} days`);
  }
  if (e.keywords.length === 0) add('warn', 'no keywords');

  if (e.kind === 'skill') {
    const m = /^Source:[ \t]*(.+)/.exec(e.body.split('\n')[0]);
    if (m && !existsSync(m[1].trim())) add('error', `skill Source path does not exist: ${m[1].trim()}`);
  }
  if ((e.kind === 'cli' || e.kind === 'script') && (e.host === 'any' || e.host === 'pc') && e.run) {
    for (const p of new Set(absolutePaths(e.run))) if (!pathExists(p)) add('warn', `path in run does not exist: ${p}`);
  }
}

export function lint(c: Catalog, opts: { today?: Date; maxAgeDays?: number } = {}): LintIssue[] {
  const today = opts.today ?? new Date();
  const maxAgeDays = opts.maxAgeDays ?? 90;
  const out: LintIssue[] = c.errors.map((e) => ({ file: e.file, level: 'error' as const, message: e.message }));
  for (const x of toolNameCollisions(c.entries)) {
    out.push({ file: x.entry.file, level: 'error', message: `tool name ${x.toolName} of "${x.entry.name}" is already used by "${x.keptBy.name}"` });
  }
  for (const e of c.entries) checkEntry(e, today, maxAgeDays, out);
  const rank = (i: LintIssue) => (i.level === 'error' ? 0 : 1);
  return out
    .map((x, i) => ({ x, i }))
    .sort((a, b) => rank(a.x) - rank(b.x) || (a.x.file < b.x.file ? -1 : a.x.file > b.x.file ? 1 : a.i - b.i))
    .map((s) => s.x);
}
