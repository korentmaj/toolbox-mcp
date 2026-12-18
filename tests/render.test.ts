import { describe, it, expect } from 'vitest';
import { toolName, toolDescription, inputSchema, renderCall } from '../src/render.js';
import type { Entry } from '../src/types.js';

const entry = (o: Partial<Entry> = {}): Entry => ({
  name: 'vault-search',
  summary: 'Search the vault',
  keywords: ['vault', 'search'],
  kind: 'cli',
  inputs: {},
  host: 'any',
  body: 'Body text here.',
  file: 'x.md',
  ...o,
});

describe('toolName', () => {
  it('toolName sanitizes', () => {
    expect(toolName('vault-search')).toBe('tb_vault-search');
    expect(toolName('Šola app.v2')).toBe('tb_sola_app_v2');
    expect(toolName('a'.repeat(100))).toHaveLength(64);
  });
  it('is stable, valid and handles undecomposable or empty names', () => {
    for (const n of ['đ', 'łódź', '...', '', 'x'.repeat(70), 'y'.repeat(70) + 'z']) {
      const t = toolName(n);
      expect(t).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
      expect(toolName(n)).toBe(t);
    }
    expect(toolName('đ')).toMatch(/^tb_entry_[0-9a-f]{8}$/);
    expect(toolName('đ')).not.toBe(toolName('ł'));
  });
});

describe('toolDescription / inputSchema', () => {
  it('description is short', () => {
    const d = toolDescription(entry());
    expect(d).toBe('Search the vault\nKeywords: vault, search');
    expect(d).not.toContain('Body text');
  });
  it('builds schema', () => {
    const e = entry({ inputs: { q: { type: 'string', required: true, description: 'd' }, n: { type: 'number' } } });
    expect(inputSchema(e)).toEqual({
      type: 'object',
      properties: { q: { type: 'string', description: 'd' }, n: { type: 'number' } },
      required: ['q'],
    });
    expect(inputSchema(entry())).toEqual({ type: 'object', properties: {} });
  });
});

describe('renderCall', () => {
  it('renders run with inputs', () => {
    const e = entry({ run: 'vault-search "{query}" --json', inputs: { query: { type: 'string', required: true } } });
    const r = renderCall(e, { query: 'who is Ana' });
    expect(r.isError).toBe(false);
    expect(r.text).toContain('vault-search "who is Ana" --json');
    expect(r.text).toContain('Body text here.');
    expect(r.text).toContain('# vault-search (cli)');
    expect(r.text).toContain('Toolbox does not run commands. Run it yourself.');
  });
  it('missing required input', () => {
    const e = entry({ run: 'x {query}', inputs: { query: { type: 'string', required: true } } });
    for (const args of [{}, { query: undefined }, { query: null }, { query: '' }]) {
      const r = renderCall(e, args);
      expect(r.isError).toBe(true);
      expect(r.text).toContain('query');
      expect(r.text).not.toContain('Run:');
    }
    expect(renderCall(entry({ inputs: { query: { type: 'string', required: true } } }), {}).isError).toBe(true);
  });
  it('host note', () => {
    const r = renderCall(entry({ run: 'ls', host: 'office' }), {});
    expect(r.text).toContain('ssh office');
    expect(r.text).toContain('Host: office');
    expect(renderCall(entry({ run: 'ls', host: 'pc' }), {}).text).not.toContain('Host:');
  });
  it('no run', () => {
    const r = renderCall(entry({ kind: 'system', run: undefined }), {});
    expect(r.isError).toBe(false);
    expect(r.text).toContain('(system)');
    expect(r.text).toContain('Body text here.');
    expect(r.text).not.toContain('Run:');
    expect(r.text).not.toContain('does not run commands');
  });
  it('never fills ${x}, @{x} and %{x}; fills dotted names', () => {
    const e = entry({ run: 'c ${x} @{x} %{x} {x} {a.b}', inputs: { x: { type: 'string' }, 'a.b': { type: 'string' } } });
    expect(renderCall(e, { x: '1', 'a.b': '2' }).text).toContain('Run: c ${x} @{x} %{x} 1 2\n');
    const only = entry({ run: 'c ${x}', inputs: { x: { type: 'string' } } });
    expect(renderCall(only, {}).text).not.toContain('Optional inputs not set');
  });
  it('leaves unknown placeholders and notes unset optional inputs', () => {
    const e = entry({ run: 'a {x} {y} {z}', inputs: { x: { type: 'string' }, y: { type: 'string' } } });
    const r = renderCall(e, { z: 1 });
    expect(r.text).toContain('Run: a {x} {y} {z}');
    expect(r.text).toContain('Optional inputs not set: x, y');
  });
  it('lists only unset inputs that appear in run', () => {
    const e = entry({ run: 'a {x}', inputs: { x: { type: 'string' }, y: { type: 'string' } } });
    expect(renderCall(e, {}).text).toContain('Optional inputs not set: x\n');
  });
  it('omits the Keywords line when there are none', () => {
    expect(toolDescription(entry({ keywords: [] }))).toBe('Search the vault');
  });
  it('passes a Windows path through unchanged', () => {
    const e = entry({ run: 'type C:\\Users\\me\\a.txt {a}', inputs: { a: { type: 'string' } } });
    expect(renderCall(e, { a: 'D:\\x y\\b.txt' }).text).toContain('Run: type C:\\Users\\me\\a.txt D:\\x y\\b.txt');
  });
  it('substitutes in a single pass, without $ patterns', () => {
    const e = entry({ run: 'c {a} {b}', inputs: { a: { type: 'string' }, b: { type: 'string' } } });
    const r = renderCall(e, { a: "$& {b} $1 $'", b: 'B' });
    expect(r.text).toContain("Run: c $& {b} $1 $' B");
  });
  it('accepts numbers and booleans, including 0 and false', () => {
    const e = entry({ run: 'c {n} {f}', inputs: { n: { type: 'number', required: true }, f: { type: 'boolean', required: true } } });
    expect(renderCall(e, { n: 0, f: false }).text).toContain('Run: c 0 false');
  });
});
