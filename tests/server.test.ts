import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer, toolNameCollisions } from '../src/server.js';
import { loadCatalog } from '../src/catalog.js';
import { renderCall } from '../src/render.js';

const fx = (n: string) => join(import.meta.dirname, 'fixtures', 'catalog', n);
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

async function connect(dir: string, mode: 'tools' | 'search' | 'names' = 'tools', watch = false) {
  const server = createServer({ dir, mode, watch });
  const client = new Client({ name: 't', version: '0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  cleanup.push(() => client.close());
  return { server, client };
}
const textOf = (r: any) => r.content[0].text as string;

function tmpCatalog(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'tb-srv-'));
  mkdirSync(join(dir, 'tools'));
  for (const [f, c] of Object.entries(files)) writeFileSync(join(dir, 'tools', f), c);
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const entryMd = (name: string, extra = '', body = 'Body.') => `---\nname: ${name}\nsummary: Sum of ${name}\nkind: cli\n${extra}---\n${body}\n`;

describe('server', () => {
  it('tools mode lists entries', async () => {
    const { client } = await connect(fx('basic'));
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toHaveLength(5);
    expect(names).toContain('tb_a-tool');
    expect(names).toContain('toolbox_search');
  });

  it('search mode lists 3 tools, always loaded', async () => {
    const { client } = await connect(fx('basic'), 'search');
    const tools = (await client.listTools()).tools;
    expect(tools.map((t) => t.name).sort()).toEqual(['toolbox_catalog', 'toolbox_get', 'toolbox_search']);
    for (const t of tools) expect(t._meta).toEqual({ 'anthropic/alwaysLoad': true });
  });

  it('names mode lists entry names in the search description, no entry tools', async () => {
    const { client } = await connect(fx('basic'), 'names');
    const tools = (await client.listTools()).tools;
    expect(tools.map((t) => t.name).sort()).toEqual(['toolbox_catalog', 'toolbox_get', 'toolbox_search']);
    const d = tools.find((t) => t.name === 'toolbox_search')!.description!;
    for (const e of loadCatalog(fx('basic')).entries) expect(d).toContain(e.name);
  });

  it('instructions are short', async () => {
    const { client } = await connect(fx('basic'));
    const ins = client.getInstructions()!;
    expect(ins.length).toBeLessThan(400);
    expect(ins.split(/[.!?]\s/).length).toBeLessThanOrEqual(5);
  });

  it('call entry tool', async () => {
    const { client } = await connect(fx('basic'));
    const e = loadCatalog(fx('basic')).entries.find((x) => x.name === 'a-tool')!;
    const r = await client.callTool({ name: 'tb_a-tool', arguments: { target: 'x' } });
    expect(textOf(r)).toBe(renderCall(e, { target: 'x' }).text);
    const miss = await client.callTool({ name: 'tb_a-tool', arguments: {} });
    expect(miss.isError).toBe(true);
    expect(textOf(miss)).toContain('target');
  });

  it('toolbox_search returns names and summaries', async () => {
    const { client } = await connect(fx('basic'));
    const r = await client.callTool({ name: 'toolbox_search', arguments: { query: 'second' } });
    expect(textOf(r).split('\n')[0]).toBe('tb_b-tool — Second tool');
    const none = await client.callTool({ name: 'toolbox_search', arguments: { query: 'zzzqqq' } });
    expect(textOf(none).split('\n')).toHaveLength(1);
    expect(textOf(none)).toContain('No toolbox entries match');
    expect(textOf(none)).toContain('toolbox_catalog');
  });

  it('toolbox_catalog shows load errors at the end', async () => {
    const { client } = await connect(fx('broken'));
    const t = textOf(await client.callTool({ name: 'toolbox_catalog', arguments: {} }));
    const i = t.indexOf('Errors:');
    expect(i).toBeGreaterThan(0);
    expect(t.slice(i)).toContain('.md');
    const bad = await client.callTool({ name: 'toolbox_catalog', arguments: { kind: 'nope' } });
    expect(bad.isError).toBe(true);
  });

  it('empty catalog', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-empty-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { client } = await connect(dir);
    const t = textOf(await client.callTool({ name: 'toolbox_search', arguments: { query: 'x' } }));
    expect(t).toContain('catalog is empty');
    expect(t).toContain(dir);
    expect(t).toContain('catalog dir not found');
  });

  it('unknown tool', async () => {
    const { client } = await connect(fx('basic'));
    expect((await client.callTool({ name: 'nope', arguments: {} })).isError).toBe(true);
    const s = await connect(fx('basic'), 'search');
    expect((await s.client.callTool({ name: 'tb_a-tool', arguments: {} })).isError).toBe(true);
  });

  it('toolbox_get by name and tool name, unfilled, with inputs', async () => {
    const dir = tmpCatalog({ 'g.md': entryMd('g', 'run: do {target} {opt}\ninputs:\n  target: {type: string, required: true, description: where}\n  opt: {type: string}\n') });
    const { client } = await connect(dir, 'search');
    for (const n of ['g', 'tb_g']) {
      const r = await client.callTool({ name: 'toolbox_get', arguments: { name: n } });
      expect(r.isError).toBeFalsy();
      expect(textOf(r)).toContain('Run: do {target} {opt}');
      expect(textOf(r)).toContain('- target (string, required): where');
      expect(textOf(r)).toContain('- opt (string)');
    }
    const bad = await client.callTool({ name: 'toolbox_get', arguments: { name: 'tb_sum' } });
    expect(bad.isError).toBe(true);
  });

  it('toolbox_get unknown gives nearest hits', async () => {
    const { client } = await connect(fx('basic'));
    const r = await client.callTool({ name: 'toolbox_get', arguments: { name: 'second' } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('tb_b-tool');
  });

  it('skill entry appends SKILL.md, or reports unreadable source', async () => {
    const skillDir = mkdtempSync(join(tmpdir(), 'tb-skill-'));
    cleanup.push(() => rmSync(skillDir, { recursive: true, force: true }));
    const skillFile = join(skillDir, 'SKILL.md');
    writeFileSync(skillFile, '# Skill text\nDo the thing.\n');
    const missing = join(skillDir, 'missing.md');
    const sk = (n: string, p: string) => entryMd(n, '', `Source: ${p}\nMore.`).replace('kind: cli', 'kind: skill');
    const dir = tmpCatalog({ 'ok.md': sk('ok', skillFile), 'bad.md': sk('bad', missing) });
    const { client } = await connect(dir);
    expect(textOf(await client.callTool({ name: 'tb_ok', arguments: {} }))).toContain('# Skill text\nDo the thing.');
    expect(textOf(await client.callTool({ name: 'toolbox_get', arguments: { name: 'ok' } }))).toContain('Do the thing.');
    const r = await client.callTool({ name: 'tb_bad', arguments: {} });
    expect(r.isError).toBeFalsy();
    expect(textOf(r)).toContain(`Could not read ${missing}: `);
    expect(textOf(await client.callTool({ name: 'toolbox_get', arguments: { name: 'bad' } }))).toContain('Could not read');
  });

  it('tool name collisions: first keeps the tool, catalog shows the rest', async () => {
    const dir = tmpCatalog({ '1.md': entryMd('a b'), '2.md': entryMd('a.b') });
    const entries = loadCatalog(dir).entries;
    const c = toolNameCollisions(entries);
    expect(c).toHaveLength(1);
    expect(c[0].toolName).toBe('tb_a_b');
    expect(c[0].entry.name).toBe(entries[1].name);
    expect(c[0].keptBy.name).toBe(entries[0].name);
    const { client } = await connect(dir);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names.filter((n) => n === 'tb_a_b')).toHaveLength(1);
    const t = textOf(await client.callTool({ name: 'toolbox_catalog', arguments: {} }));
    expect(t.slice(t.indexOf('Errors:'))).toContain('tb_a_b');
  });

  it('watch reloads and notifies; close stops it; missing tools dir is fine', async () => {
    const dir = tmpCatalog({ 'one.md': entryMd('one') });
    const server = createServer({ dir, mode: 'tools', watch: true });
    const client = new Client({ name: 't', version: '0' });
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });
    let changed = 0;
    const { ToolListChangedNotificationSchema } = await import('@modelcontextprotocol/sdk/types.js');
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => void changed++);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    writeFileSync(join(dir, 'tools', 'two.md'), entryMd('two'));
    const deadline = Date.now() + 5000;
    while (!changed && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    expect(changed).toBeGreaterThan(0);
    expect((await client.listTools()).tools.map((t) => t.name)).toContain('tb_two');

    await server.close();
    const seen = changed;
    writeFileSync(join(dir, 'tools', 'three.md'), entryMd('three'));
    await new Promise((r) => setTimeout(r, 800));
    expect(changed).toBe(seen);

    const empty = mkdtempSync(join(tmpdir(), 'tb-nowatch-'));
    cleanup.push(() => rmSync(empty, { recursive: true, force: true }));
    const s2 = createServer({ dir: empty, mode: 'tools', watch: true });
    cleanup.push(() => s2.close());
  });

  it('entry tools have no _meta', async () => {
    const { client } = await connect(fx('basic'));
    const entry = (await client.listTools()).tools.find((t) => t.name === 'tb_a-tool')!;
    expect(entry._meta).toBeUndefined();
  });

  it('empty tools dir gives the reason', async () => {
    const dir = tmpCatalog({});
    const { client } = await connect(dir);
    const t = textOf(await client.callTool({ name: 'toolbox_search', arguments: { query: 'x' } }));
    expect(t).toContain(`no .md files in ${join(dir, 'tools')}`);
  });

  it('tools is a file: server starts, reports it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-file-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'tools'), 'not a dir');
    const { client } = await connect(dir);
    const t = textOf(await client.callTool({ name: 'toolbox_search', arguments: { query: 'x' } }));
    expect(t).toContain('catalog is empty');
    expect(t).toContain('Errors:');
  });

  it('collided entries are shown by a name toolbox_get opens', async () => {
    const dir = tmpCatalog({ '1.md': entryMd('a b', '', 'First body.'), '2.md': entryMd('a.b', '', 'Second body zebra.') });
    const { client } = await connect(dir);
    const r = textOf(await client.callTool({ name: 'toolbox_search', arguments: { query: 'zebra' } }));
    const shown = r.split('\n')[0].split(' — ')[0];
    expect(shown).toBe('a.b');
    const got = textOf(await client.callTool({ name: 'toolbox_get', arguments: { name: shown } }));
    expect(got).toContain('Second body zebra.');
    const kept = textOf(await client.callTool({ name: 'toolbox_search', arguments: { query: 'First' } }));
    expect(kept.split('\n')[0].startsWith('tb_a_b — ')).toBe(true);
  });

  it('invalid k falls back to 5; schema says integer >= 1', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 8; i++) files[`e${i}.md`] = entryMd(`item${i}`, 'keywords: [gizmo]\n');
    const { client } = await connect(tmpCatalog(files));
    for (const k of [0, 2.5, 'abc', -1]) {
      const r = textOf(await client.callTool({ name: 'toolbox_search', arguments: { query: 'gizmo', k } }));
      expect(r.split('\n\n')[0].split('\n')).toHaveLength(5);
      expect(r).toContain('Best hit in full');
    }
    const r2 = textOf(await client.callTool({ name: 'toolbox_search', arguments: { query: 'gizmo', k: 2 } }));
    expect(r2.split('\n\n')[0].split('\n')).toHaveLength(2);
    const t = (await client.listTools()).tools.find((x) => x.name === 'toolbox_search')!;
    expect((t.inputSchema.properties as any).k).toMatchObject({ type: 'integer', minimum: 1 });
  });
});

describe('stale catalog', () => {
  const names = async (client: Client) => (await client.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('tb_'));
  const put = (dir: string, name: string) => {
    mkdirSync(join(dir, 'tools'), { recursive: true });
    writeFileSync(join(dir, 'tools', `${name}.md`), entryMd(name));
  };
  const emptyDir = () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-stale-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  };
  const removeTools = (dir: string) => rmSync(join(dir, 'tools'), { recursive: true, force: true, maxRetries: 5 });

  for (const watch of [false, true]) {
    it(`tools folder missing at start, then created (watch ${watch})`, async () => {
      const dir = emptyDir();
      const { client } = await connect(dir, 'tools', watch);
      expect(await names(client)).toEqual([]);
      put(dir, 'late');
      expect(textOf(await client.callTool({ name: 'toolbox_search', arguments: { query: 'late' } }))).toMatch(/^tb_late — /);
      expect(await names(client)).toEqual(['tb_late']);
    });

    it(`tools folder deleted and recreated with other files (watch ${watch})`, async () => {
      const dir = emptyDir();
      put(dir, 'old');
      const { client } = await connect(dir, 'tools', watch);
      expect(await names(client)).toEqual(['tb_old']);
      removeTools(dir);
      expect(textOf(await client.callTool({ name: 'toolbox_catalog', arguments: {} }))).toContain('catalog dir not found');
      put(dir, 'fresh');
      expect(await names(client)).toEqual(['tb_fresh']);
      expect((await client.callTool({ name: 'tb_old', arguments: {} })).isError).toBe(true);
    });
  }

  it('an edited file is seen on the next call', async () => {
    const dir = emptyDir();
    put(dir, 'one');
    const { client } = await connect(dir);
    writeFileSync(join(dir, 'tools', 'one.md'), entryMd('one', '', 'A longer new body.'));
    expect(textOf(await client.callTool({ name: 'tb_one', arguments: {} }))).toContain('A longer new body.');
  });

  it('notifies when the folder appears, is recreated and changes after that; close stops it', async () => {
    const { ToolListChangedNotificationSchema } = await import('@modelcontextprotocol/sdk/types.js');
    const dir = emptyDir();
    const { client, server } = await connect(dir, 'tools', true);
    let changed = 0;
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => void changed++);
    const settle = () => new Promise((r) => setTimeout(r, 2600));
    const expectNotice = async (act: () => void) => {
      await settle();
      const before = changed;
      act();
      await vi.waitFor(() => expect(changed).toBeGreaterThan(before), { timeout: 8000, interval: 50 });
    };
    await expectNotice(() => put(dir, 'a'));
    await expectNotice(() => put(dir, 'b'));
    await expectNotice(() => {
      removeTools(dir);
      put(dir, 'c');
    });
    await expectNotice(() => put(dir, 'd'));
    expect(await names(client)).toEqual(['tb_c', 'tb_d']);

    await settle();
    await server.close();
    const seen = changed;
    removeTools(dir);
    put(dir, 'e');
    await settle();
    expect(changed).toBe(seen);
  }, 60_000);
});
