import { createHash } from 'node:crypto';
import type { Entry } from './types.js';

const MAX_NAME = 64;
const PREFIX = 'tb_';

/**
 * `{name}` placeholders in a `run` line. `${VAR}`, `@{...}` and curl's `%{http_code}` are not placeholders.
 * Use it only with replace/matchAll: it is global, so test/exec would keep state.
 */
export const PLACEHOLDER = /(?<![$@%])\{([A-Za-z0-9_.-]+)\}/g;

const shortHash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 8);

/** Valid, stable MCP tool name: 'tb_' + sanitized entry name, at most 64 chars. */
export function toolName(name: string): string {
  const clean = name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_')
    .replace(/_+/g, '_');
  if (!/[a-z0-9]/.test(clean)) return `${PREFIX}entry_${shortHash(name)}`;
  const full = PREFIX + clean;
  if (full.length <= MAX_NAME) return full;
  // Truncated names would collide on a shared prefix, so end them with a hash.
  return `${full.slice(0, MAX_NAME - 9)}_${shortHash(name)}`;
}

export function toolDescription(e: Entry): string {
  return e.keywords.length ? `${e.summary}\nKeywords: ${e.keywords.join(', ')}` : e.summary;
}

export function inputSchema(e: Entry): object {
  const properties: Record<string, object> = {};
  const required: string[] = [];
  for (const [key, spec] of Object.entries(e.inputs)) {
    properties[key] = spec.description ? { type: spec.type, description: spec.description } : { type: spec.type };
    if (spec.required) required.push(key);
  }
  return required.length ? { type: 'object', properties, required } : { type: 'object', properties };
}

const isMissing = (v: unknown) => v === undefined || v === null || v === '';

export function renderCall(e: Entry, args: Record<string, unknown>): { text: string; isError: boolean } {
  const missing = Object.entries(e.inputs)
    .filter(([k, s]) => s.required && isMissing(args[k]))
    .map(([k]) => k);
  if (missing.length) {
    return { text: `Missing required input: ${missing.join(', ')}. Call ${toolName(e.name)} again with it.`, isError: true };
  }

  const lines = [`# ${e.name} (${e.kind})`];

  if (e.run) {
    // Single pass: a function replacer ignores `$&` patterns and never re-scans substituted text.
    const used = new Set<string>();
    const run = e.run.replace(PLACEHOLDER, (m, key: string) => {
      if (!Object.hasOwn(e.inputs, key)) return m;
      used.add(key);
      return isMissing(args[key]) ? m : String(args[key]);
    });
    lines.push(`Run: ${run}`);
    const unset = Object.keys(e.inputs).filter((k) => isMissing(args[k]) && used.has(k));
    if (unset.length) lines.push(`Optional inputs not set: ${unset.join(', ')}`);
  }
  if (e.host !== 'any' && e.host !== 'pc') lines.push(`Host: ${e.host} — run it with ssh ${e.host} "<cmd>"`);
  if (e.run) lines.push('Toolbox does not run commands. Run it yourself.');
  if (e.body) lines.push('', e.body);
  return { text: lines.join('\n'), isError: false };
}
