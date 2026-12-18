#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadCatalog } from './catalog.js';
import { importScripts, importSkills, writeEntries } from './import.js';
import { lint } from './lint.js';
import { toolName } from './render.js';
import { search } from './search.js';
import { createServer, describeEntry, entryLine, toolNameCollisions } from './server.js';
import { KINDS, type Entry } from './types.js';

const USAGE = `toolbox - MCP server and CLI over a folder of Markdown tool entries

Usage:
  toolbox serve                        start the MCP server on stdio
  toolbox search "<query>" [--k N] [--json]
  toolbox catalog [--kind K] [--json]
  toolbox get <name>
  toolbox lint                         exit 1 when there is an error
  toolbox import skills <dir> [--overwrite]
  toolbox import scripts <dir> [--overwrite]

Options:
  --dir <path>   catalog folder (default: env TOOLBOX_DIR); entries live in <dir>/tools
  -h, --help     show this text

Environment:
  TOOLBOX_DIR    catalog folder
  TOOLBOX_MODE   tools (default) | search
`;

const NO_DIR = 'TOOLBOX_DIR is not set. Set it or pass --dir <path> to a folder with a tools/ subfolder.';

class UsageError extends Error {}

function fail(message: string, code = 1): never {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

function summaryOf(e: Entry, collided: boolean) {
  return {
    name: e.name,
    tool: collided ? null : toolName(e.name),
    kind: e.kind,
    summary: e.summary,
    ...(e.run !== undefined ? { run: e.run } : {}),
    host: e.host,
    file: e.file,
  };
}

function loadForCli(dir: string) {
  const catalog = loadCatalog(dir);
  const bad = catalog.errors.length;
  if (bad) process.stderr.write(`${bad} entr${bad === 1 ? 'y' : 'ies'} could not be loaded. Run "toolbox lint" for details.\n`);
  return catalog;
}

async function serve(dir: string | undefined): Promise<void> {
  const raw = process.env.TOOLBOX_MODE;
  let mode: 'tools' | 'search' | 'names' = 'tools';
  if (raw === 'tools' || raw === 'search' || raw === 'names') mode = raw;
  else if (raw !== undefined && raw !== '') process.stderr.write(`Invalid TOOLBOX_MODE "${raw}"; using "tools". Valid: tools, search.\n`);
  const server = createServer({ dir: dir ?? '', mode, watch: Boolean(dir) });
  await server.connect(new StdioServerTransport());
  const stop = () => void server.close().finally(() => process.exit(0));
  process.stdin.on('end', stop);
  process.stdin.on('close', stop);
}

async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      dir: { type: 'string' },
      k: { type: 'string' },
      kind: { type: 'string' },
      json: { type: 'boolean' },
      overwrite: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [cmd, ...rest] = positionals;
  if (values.help || !cmd) {
    process.stdout.write(USAGE);
    return;
  }
  const dir = values.dir ?? (process.env.TOOLBOX_DIR || undefined);

  if (cmd === 'serve') return serve(dir);
  if (!['search', 'catalog', 'get', 'lint', 'import'].includes(cmd)) throw new UsageError(`Unknown command "${cmd}".\n\n${USAGE}`);
  if (!dir) fail(NO_DIR);

  if (cmd === 'import') {
    const [what, src] = rest;
    if ((what !== 'skills' && what !== 'scripts') || !src) throw new UsageError('Usage: toolbox import skills|scripts <dir> [--overwrite]');
    const { items, withoutDescription } = what === 'skills' ? { items: importSkills(src), withoutDescription: undefined } : importScripts(src);
    const { written, skipped, clashes } = writeEntries(items, dir, values.overwrite === true);
    for (const f of written) process.stdout.write(`written ${f}\n`);
    for (const f of skipped) process.stdout.write(`skipped ${f} (exists; use --overwrite)\n`);
    for (const c of clashes) process.stdout.write(`skipped ${c.source} (name clash: same file as ${c.keptBy}, ${c.file}; rename one)\n`);
    process.stdout.write(`${written.length} written, ${skipped.length + clashes.length} skipped\n`);
    if (withoutDescription !== undefined) process.stdout.write(`${withoutDescription} script(s) without a "Description:" header, not imported\n`);
    return;
  }

  if (cmd === 'lint') {
    const issues = lint(loadCatalog(dir));
    for (const i of issues) process.stdout.write(`${i.level} ${i.file}: ${i.message}\n`);
    const errors = issues.filter((i) => i.level === 'error').length;
    process.stdout.write(`${errors} error(s), ${issues.length - errors} warning(s)\n`);
    process.exitCode = errors ? 1 : 0;
    return;
  }

  const catalog = loadForCli(dir);
  const collided = new Set(toolNameCollisions(catalog.entries).map((c) => c.entry));
  const line = (e: Entry) => entryLine(e, collided.has(e));

  if (cmd === 'get') {
    const name = rest[0];
    if (!name) throw new UsageError('Usage: toolbox get <name>');
    const e = catalog.entries.find((x) => x.name === name) ?? catalog.entries.find((x) => !collided.has(x) && toolName(x.name) === name);
    if (!e) {
      const near = search(catalog.entries, name.replace(/^tb_/, ''), 3).map((h) => line(h.entry));
      fail([`No entry named "${name}".`, ...(near.length ? ['Nearest:', ...near] : [])].join('\n'));
    }
    process.stdout.write(`${describeEntry(e)}\n`);
    return;
  }

  if (cmd === 'search') {
    const query = rest.join(' ');
    if (!query) throw new UsageError('Usage: toolbox search "<query>" [--k N] [--json]');
    const k = values.k === undefined ? 5 : Number(values.k);
    if (!Number.isInteger(k) || k < 1) throw new UsageError('--k must be a whole number of at least 1');
    const hits = search(catalog.entries, query, k);
    if (values.json) process.stdout.write(`${JSON.stringify(hits.map((h) => ({ ...summaryOf(h.entry, collided.has(h.entry)), score: h.score })), null, 2)}\n`);
    else process.stdout.write(hits.length ? `${hits.map((h) => line(h.entry)).join('\n')}\n` : 'No matches\n');
    return;
  }

  // catalog
  if (values.kind !== undefined && !(KINDS as readonly string[]).includes(values.kind)) {
    throw new UsageError(`Unknown kind "${values.kind}". Use one of: ${KINDS.join(', ')}.`);
  }
  const entries = catalog.entries.filter((e) => !values.kind || e.kind === values.kind);
  if (values.json) process.stdout.write(`${JSON.stringify(entries.map((e) => summaryOf(e, collided.has(e))), null, 2)}\n`);
  else process.stdout.write(entries.length ? `${entries.map((e) => `${line(e)} [${e.kind}]`).join('\n')}\n` : 'No entries\n');
}

main(process.argv.slice(2)).catch((e) => {
  if (e instanceof UsageError) fail(e.message);
  const msg = e instanceof Error ? e.message : String(e);
  fail(/^(Unknown option|Unexpected argument|Option)/.test(msg) || (e as { code?: string }).code?.startsWith('ERR_PARSE_ARGS') ? `${msg}\n\n${USAGE}` : `Error: ${msg}`);
});
