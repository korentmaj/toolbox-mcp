import { describe, it, expect, beforeAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = join(import.meta.dirname, '..');
const examples = join(root, 'examples');
const cli = join(root, 'dist', 'cli.js');

beforeAll(() => {
  const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  const r = spawnSync(process.execPath, [tsc], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`build failed:\n${r.stdout}${r.stderr}`);
}, 60_000);

function run(args: string[], env: Record<string, string | undefined> = {}) {
  const r = spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    env: { ...process.env, TOOLBOX_DIR: undefined, TOOLBOX_MODE: undefined, ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe('cli', () => {
  it('search --json returns entries with score', () => {
    const r = run(['search', 'git', '--json', '--dir', examples]);
    expect(r.code).toBe(0);
    const hits = JSON.parse(r.out);
    expect(hits[0].name).toBe('git-log-summary');
    expect(hits[0]).toMatchObject({ tool: 'tb_git-log-summary', kind: 'cli', host: 'any' });
    expect(typeof hits[0].score).toBe('number');
    expect(hits[0].run).toContain('git -C');
    expect(hits[0].file).toMatch(/git-log-summary\.md$/);
  });

  it('search text, no hits and TOOLBOX_DIR env', () => {
    expect(run(['search', 'weather'], { TOOLBOX_DIR: examples }).out).toMatch(/^tb_weather-cli — /);
    const none = run(['search', 'zzzqqq', '--dir', examples]);
    expect([none.code, none.out]).toEqual([0, 'No matches\n']);
    expect(run(['search', 'zzzqqq', '--json', '--dir', examples]).out.trim()).toBe('[]');
  });

  it('catalog lists all, filters by kind, json has no score', () => {
    expect(run(['catalog', '--dir', examples]).out.trim().split('\n')).toHaveLength(4);
    const sys = JSON.parse(run(['catalog', '--kind', 'system', '--json', '--dir', examples]).out);
    expect(sys.map((e: { name: string }) => e.name)).toEqual(['backup-system']);
    expect(sys[0]).not.toHaveProperty('score');
    expect(run(['catalog', '--kind', 'nope', '--dir', examples]).code).toBe(1);
  });

  it('get prints the entry, unknown name exits 1', () => {
    const ok = run(['get', 'weather-cli', '--dir', examples]);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('Run: curl "https://wttr.in/{city}?format=3"');
    expect(ok.out).toContain('- city (string, required)');
    expect(run(['get', 'tb_weather-cli', '--dir', examples]).code).toBe(0);
    const bad = run(['get', 'nope', '--dir', examples]);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('No entry named "nope"');
  });

  it('lint passes on the examples, fails on a broken entry', () => {
    const ok = run(['lint', '--dir', examples]);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('0 error(s)');
    const dir = mkdtempSync(join(tmpdir(), 'tb-cli-'));
    try {
      mkdirSync(join(dir, 'tools'));
      writeFileSync(join(dir, 'tools', 'bad.md'), 'no frontmatter');
      const r = run(['lint', '--dir', dir]);
      expect(r.code).toBe(1);
      expect(r.out).toContain('missing frontmatter');
      const s = run(['search', 'x', '--dir', dir]);
      expect(s.err).toMatch(/1 entry could not be loaded.*toolbox lint/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('without a directory commands exit 1, usage and unknown command', () => {
    const r = run(['catalog']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('TOOLBOX_DIR is not set');
    expect(run(['--help']).out).toContain('Usage:');
    expect(run([]).out).toContain('Usage:');
    const u = run(['frobnicate']);
    expect(u.code).toBe(1);
    expect(u.err).toContain('Unknown command');
  });

  it('import scripts writes entries and skips existing ones', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-cli-'));
    try {
      const scripts = join(dir, 'scripts');
      mkdirSync(scripts);
      writeFileSync(join(scripts, 'hello.sh'), '#!/bin/sh\n# Description: Say hello.\necho hello\n');
      const cat = join(dir, 'cat');
      const first = run(['import', 'scripts', scripts, '--dir', cat]);
      expect(first.code).toBe(0);
      const second = run(['import', 'scripts', scripts, '--dir', cat]);
      expect(second.out).toMatch(/0 written, 1 skipped/);
      expect(readFileSync(join(cat, 'tools', 'hello.md'), 'utf8')).toContain('name: hello');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('cli more', () => {
  const entry = (name: string) => `---\nname: ${name}\nsummary: s\nkind: cli\nkeywords: [dup]\nupdated: 2026-12-17\n---\n`;

  it('json output has tool null for an entry whose tool name is taken', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-cli-'));
    try {
      mkdirSync(join(dir, 'tools'));
      writeFileSync(join(dir, 'tools', 'a.md'), entry('my tool'));
      writeFileSync(join(dir, 'tools', 'b.md'), entry('my_tool'));
      const cat = JSON.parse(run(['catalog', '--json', '--dir', dir]).out);
      expect(cat.map((e: { name: string; tool: string | null }) => [e.name, e.tool])).toEqual([['my tool', 'tb_my_tool'], ['my_tool', null]]);
      const hits = JSON.parse(run(['search', 'dup', '--json', '--dir', dir]).out);
      expect(hits.find((h: { name: string }) => h.name === 'my_tool').tool).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('search --k limits hits and rejects a bad value', () => {
    expect(JSON.parse(run(['search', 'search', '--k', '1', '--json', '--dir', examples]).out)).toHaveLength(1);
    const bad = run(['search', 'git', '--k', '0', '--dir', examples]);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('--k must be a whole number');
  });

  it('import skills writes an entry from SKILL.md', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-cli-'));
    try {
      mkdirSync(join(dir, 'skills', 'greeter'), { recursive: true });
      writeFileSync(join(dir, 'skills', 'greeter', 'SKILL.md'), '---\nname: greeter\ndescription: Greets people politely. Use when saying hello.\n---\n\nBody.\n');
      const cat = join(dir, 'cat');
      const r = run(['import', 'skills', join(dir, 'skills'), '--dir', cat]);
      expect(r.code).toBe(0);
      expect(r.out).toMatch(/1 written, 0 skipped/);
      const text = readFileSync(join(cat, 'tools', 'greeter.md'), 'utf8');
      expect(text).toContain('name: greeter');
      expect(text).toContain('kind: skill');
      expect(run(['import', 'skills', join(dir, 'skills'), '--dir', cat]).out).toMatch(/0 written, 1 skipped/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('import scripts reports name clashes and scripts without a Description', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-cli-'));
    try {
      const scripts = join(dir, 'scripts');
      mkdirSync(scripts);
      writeFileSync(join(scripts, 'same.py'), '# Description: One.\n');
      writeFileSync(join(scripts, 'same.sh'), '# Description: Two.\n');
      writeFileSync(join(scripts, 'plain.sh'), 'echo hi\n');
      const r = run(['import', 'scripts', scripts, '--dir', join(dir, 'cat'), '--overwrite']);
      expect(r.code).toBe(0);
      const skipped = r.out.split('\n').find((l) => l.startsWith('skipped'))!;
      expect(skipped).toContain(join(scripts, 'same.sh'));
      expect(skipped).toContain(`same file as ${join(scripts, 'same.py')}`);
      expect(r.out).not.toContain('use --overwrite');
      expect(r.out).toContain('1 written, 1 skipped');
      expect(r.out).toContain('1 script(s) without a "Description:" header');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serve exits 0 when stdin ends', () => {
    const r = spawnSync(process.execPath, [cli, 'serve'], {
      input: '',
      encoding: 'utf8',
      timeout: 15_000,
      env: { ...process.env, TOOLBOX_DIR: examples, TOOLBOX_MODE: undefined },
    });
    expect(r.error).toBeUndefined();
    expect(r.status).toBe(0);
  });

  it('serve warns on stderr about an invalid TOOLBOX_MODE', () => {
    const r = spawnSync(process.execPath, [cli, 'serve'], {
      input: '',
      encoding: 'utf8',
      timeout: 15_000,
      env: { ...process.env, TOOLBOX_DIR: examples, TOOLBOX_MODE: 'bogus' },
    });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain('Invalid TOOLBOX_MODE "bogus"; using "tools"');
  });
});

describe('serve (stdio end to end)', () => {
  async function connect(env: Record<string, string>) {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cli, 'serve'],
      env: { ...(process.env as Record<string, string>), ...env },
      stderr: 'pipe',
    });
    const client = new Client({ name: 't', version: '0' });
    await client.connect(transport);
    return client;
  }
  const textOf = (r: unknown) => (r as { content: { text: string }[] }).content[0].text;

  it('serves examples: search and a tb_ tool', async () => {
    const client = await connect({ TOOLBOX_DIR: examples });
    try {
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names).toContain('tb_weather-cli');
      const hit = await client.callTool({ name: 'toolbox_search', arguments: { query: 'weather' } });
      expect(textOf(hit)).toMatch(/^tb_weather-cli — /);
      const call = await client.callTool({ name: 'tb_weather-cli', arguments: { city: 'Berlin' } });
      expect(textOf(call)).toContain('Run: curl "https://wttr.in/Berlin?format=3"');
    } finally {
      await client.close();
    }
  }, 30_000);

  it('starts without TOOLBOX_DIR and says the catalog is empty', async () => {
    const client = await connect({ TOOLBOX_DIR: '' });
    try {
      const r = await client.callTool({ name: 'toolbox_search', arguments: { query: 'x' } });
      expect(textOf(r)).toContain('TOOLBOX_DIR is not set');
    } finally {
      await client.close();
    }
  }, 30_000);
});
