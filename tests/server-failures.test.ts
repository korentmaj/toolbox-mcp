import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

const fail = vi.hoisted(() => ({ readdir: false }));
vi.mock('node:fs', async (orig) => {
  const real = await orig<typeof import('node:fs')>();
  return {
    ...real,
    readdirSync: ((...a: unknown[]) => {
      if (fail.readdir) throw new Error('EPERM: operation not permitted, scandir');
      return (real.readdirSync as (...x: unknown[]) => unknown)(...a);
    }) as typeof real.readdirSync,
  };
});

const { createServer } = await import('../src/server.js');
const { loadCatalog } = await import('../src/catalog.js');

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  fail.readdir = false;
  while (cleanup.length) await cleanup.pop()!();
});
const textOf = (r: any) => r.content[0].text as string;
const entryMd = (n: string) => `---\nname: ${n}\nsummary: Sum ${n}\nkind: cli\n---\nBody.\n`;

function catalogDir() {
  const dir = mkdtempSync(join(tmpdir(), 'tb-fail-'));
  mkdirSync(join(dir, 'tools'));
  writeFileSync(join(dir, 'tools', 'one.md'), entryMd('one'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe('directory read failures', () => {
  it('loadCatalog returns a LoadError instead of throwing', () => {
    const dir = catalogDir();
    fail.readdir = true;
    const c = loadCatalog(dir);
    expect(c.entries).toEqual([]);
    expect(c.errors).toHaveLength(1);
    expect(c.errors[0].message).toContain('EPERM');
  });

  it('server starts on a failing first load', async () => {
    const dir = catalogDir();
    fail.readdir = true;
    const server = createServer({ dir, mode: 'tools' });
    const client = new Client({ name: 't', version: '0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });
    await Promise.all([server.connect(a), client.connect(b)]);
    const t = textOf(await client.callTool({ name: 'toolbox_search', arguments: { query: 'one' } }));
    expect(t).toContain('EPERM');
  });

  it('a throwing reload keeps the last good catalog and shows the error', async () => {
    const dir = catalogDir();
    const server = createServer({ dir, mode: 'tools', watch: true });
    const client = new Client({ name: 't', version: '0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });
    await Promise.all([server.connect(a), client.connect(b)]);
    fail.readdir = true;
    writeFileSync(join(dir, 'tools', 'two.md'), entryMd('two'));
    await new Promise((r) => setTimeout(r, 900));
    const t = textOf(await client.callTool({ name: 'toolbox_catalog', arguments: {} }));
    expect(t).toContain('tb_one');
    expect(t.slice(t.indexOf('Errors:'))).toContain('EPERM');
  });

  it('recovers on the next call once the folder is readable again', async () => {
    const dir = catalogDir();
    const server = createServer({ dir, mode: 'tools' });
    const client = new Client({ name: 't', version: '0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });
    await Promise.all([server.connect(a), client.connect(b)]);
    const list = async () => textOf(await client.callTool({ name: 'toolbox_catalog', arguments: {} }));
    fail.readdir = true;
    const broken = await list();
    expect(broken).toContain('tb_one');
    expect(broken).toContain('EPERM');
    fail.readdir = false;
    const ok = await list();
    expect(ok).toContain('tb_one');
    expect(ok).not.toContain('Errors:');
  });
});
