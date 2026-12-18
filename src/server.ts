import { readFileSync, statSync, watch, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { catalogSignature, loadCatalog, READ_FAILED } from './catalog.js';
import { inputSchema, renderCall, toolDescription, toolName } from './render.js';
import { search } from './search.js';
import { KINDS, type Catalog, type Entry } from './types.js';

type Result = { content: { type: 'text'; text: string }[]; isError?: boolean };

const INSTRUCTIONS =
  'Toolbox is a catalog of the owner\'s own tools, scripts, systems and skills. ' +
  'The owner has a ready tool for most recurring tasks. For every task, call toolbox_search FIRST, ' +
  'before Bash, Glob, Grep, Read or writing code. Then call toolbox_get on the best hit. ' +
  'Calls return instructions and the command to run; nothing is executed.';

const NO_DIR = 'TOOLBOX_DIR is not set';
const NO_DIR_TEXT = 'The toolbox catalog is empty: TOOLBOX_DIR is not set. Set it (or start with --dir) to a folder with a tools/ subfolder.';
const ALWAYS = { 'anthropic/alwaysLoad': true };
const WATCH_DEBOUNCE_MS = 300;
const WATCH_RECHECK_MS = 2000;

const text = (t: string, isError = false): Result => (isError ? { content: [{ type: 'text', text: t }], isError } : { content: [{ type: 'text', text: t }] });

/** Entries whose sanitized tool name is already taken by an earlier entry. */
export function toolNameCollisions(entries: Entry[]): { entry: Entry; keptBy: Entry; toolName: string }[] {
  const owner = new Map<string, Entry>();
  const out: { entry: Entry; keptBy: Entry; toolName: string }[] = [];
  for (const entry of entries) {
    const tn = toolName(entry.name);
    const keptBy = owner.get(tn);
    if (keptBy) out.push({ entry, keptBy, toolName: tn });
    else owner.set(tn, entry);
  }
  return out;
}

/** For skill entries: append the SKILL.md named by a `Source: <path>` first body line. */
function withSkillSource(e: Entry, rendered: string): string {
  if (e.kind !== 'skill') return rendered;
  const m = /^Source:[ \t]*(.+)/.exec(e.body.split('\n')[0]);
  if (!m) return rendered;
  const path = m[1].trim();
  try {
    return `${rendered}\n\n${readFileSync(path, 'utf8')}`;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return `${rendered}\nCould not read ${path}: ${reason}`;
  }
}

/** The text of toolbox_get for one entry: body, run line with placeholders, inputs, skill source. */
export function describeEntry(e: Entry): string {
  // Unfilled placeholders are wanted here, so required inputs are not enforced.
  const relaxed: Entry = { ...e, inputs: Object.fromEntries(Object.entries(e.inputs).map(([k, s]) => [k, { ...s, required: false }])) };
  const rendered = renderCall(relaxed, {}).text.replace(/\nOptional inputs not set: .*/, '');
  const inputs = Object.entries(e.inputs).map(
    ([k, s]) => `- ${k} (${s.type}${s.required ? ', required' : ''})${s.description ? `: ${s.description}` : ''}`,
  );
  const full = inputs.length ? `${rendered}\n\nInputs:\n${inputs.join('\n')}` : rendered;
  return withSkillSource(e, full);
}

/** One list line: tool name (raw name for a collided entry, which has no tool) and summary. */
export function entryLine(e: Entry, collided: boolean): string {
  return `${collided ? e.name : toolName(e.name)} — ${e.summary}`;
}

export function createServer(opts: { dir: string; mode: 'tools' | 'search' | 'names'; watch?: boolean }): Server {
  // No dir (TOOLBOX_DIR unset): serve an empty catalog and say why, never read the working directory.
  const load = (): Catalog =>
    opts.dir ? loadCatalog(opts.dir) : { dir: '', entries: [], errors: [{ file: '', message: NO_DIR }] };
  const sign = () => (opts.dir ? catalogSignature(opts.dir) : '');
  // Taken before the load, so a change during the load is seen as a change on the next call.
  let signature: string | undefined = sign();
  let catalog: Catalog = load();
  let collisions = toolNameCollisions(catalog.entries);
  let reloadError: string | undefined;
  const refresh = (next = sign()) => {
    signature = undefined; // a failed reload is tried again on the next call
    try {
      const loaded = load();
      const readError = loaded.errors.find((e) => e.message.startsWith(READ_FAILED));
      if (readError) {
        reloadError = `reload failed, showing the last good catalog: ${readError.message}`;
        return;
      }
      catalog = loaded;
      collisions = toolNameCollisions(catalog.entries);
      reloadError = undefined;
      signature = next;
    } catch (err) {
      reloadError = `reload failed, showing the last good catalog: ${err instanceof Error ? err.message : String(err)}`;
    }
  };
  /** Reload when the folder differs from what was loaded; runs before every list and call. */
  const refreshIfChanged = () => {
    const next = sign();
    if (next !== signature) refresh(next);
  };
  const dropped = () => new Set(collisions.map((c) => c.entry));
  const listed = () => {
    const skip = dropped();
    return catalog.entries.filter((e) => !skip.has(e));
  };
  const errorLines = (): string[] => [
    ...(reloadError ? [reloadError] : []),
    ...catalog.errors.map((e) => `${e.file}: ${e.message}`),
    ...collisions.map((c) => `${c.entry.file}: tool name ${c.toolName} of "${c.entry.name}" is already used by "${c.keptBy.name}"; not listed as a tool`),
  ];
  const emptyText = () =>
    !opts.dir
      ? NO_DIR_TEXT
      : [
          `The toolbox catalog is empty (dir: ${opts.dir}).`,
          ...(errorLines().length ? ['Errors:', ...errorLines()] : [`Reason: no .md files in ${join(opts.dir, 'tools')}`]),
        ].join('\n');
  // A collided entry has no tool of its own: show the raw name, which toolbox_get resolves.
  const line = (e: Entry) => entryLine(e, dropped().has(e));

  const server = new Server(
    { name: 'toolbox', version: '0.1.0' },
    { capabilities: { tools: { listChanged: true } }, instructions: INSTRUCTIONS },
  );

  server.setRequestHandler(ListToolsRequestSchema, () => {
    refreshIfChanged();
    const meta = (name: string, description: string, properties: object, required: string[] = []) => ({
      name,
      description,
      inputSchema: { type: 'object' as const, properties, ...(required.length ? { required } : {}) },
      _meta: ALWAYS,
    });
    const tools: Record<string, unknown>[] = [
      meta('toolbox_search', 'FIRST STEP for every task: search the owner\'s own tools (scripts, CLIs, systems, skills) before Bash, Glob, Grep, Read or writing code. ' +
        'The owner has a ready tool for most recurring tasks (recordings, time reports, PDFs, servers, deploys, mail, PCs, costs). ' +
        'Query with 2-5 English keywords. Returns tool names with summaries; then call toolbox_get on the best hit.' +
        // names mode: every entry name, no descriptions, so the agent recognizes its tools at low cost
        (opts.mode === 'names' && listed().length ? ` Tools: ${listed().map((e) => e.name).join(', ')}.` : ''), {
        query: { type: 'string', description: 'What you want to do' },
        k: { type: 'integer', minimum: 1, description: 'Max hits (default 5)' },
      }, ['query']),
      meta('toolbox_catalog', 'List every toolbox entry, optionally one kind, and any load errors.', {
        kind: { type: 'string', enum: [...KINDS] },
      }),
      meta('toolbox_get', 'Get one entry (name or tb_ tool name): body, run line and inputs.', {
        name: { type: 'string' },
      }, ['name']),
    ];
    if (opts.mode === 'tools') {
      for (const e of listed()) {
        tools.push({ name: toolName(e.name), description: toolDescription(e), inputSchema: inputSchema(e) });
      }
    }
    return { tools } as { tools: never[] };
  });

  const find = (name: string): Entry | undefined => {
    const byName = catalog.entries.find((e) => e.name === name);
    if (byName) return byName;
    return listed().find((e) => toolName(e.name) === name);
  };

  server.setRequestHandler(CallToolRequestSchema, (req): Result => {
    refreshIfChanged();
    const { name } = req.params;
    const args = (req.params.arguments ?? {}) as Record<string, unknown>;

    if (name === 'toolbox_search') {
      const query = typeof args.query === 'string' ? args.query : '';
      const k = typeof args.k === 'number' && Number.isInteger(args.k) && args.k >= 1 ? args.k : 5;
      if (catalog.entries.length === 0) return text(emptyText());
      const hits = search(catalog.entries, query, k);
      if (!hits.length) return text(`No toolbox entries match "${query}". Try other words, or list everything with toolbox_catalog.`);
      // The best hit comes in full, so one call is enough to act on it.
      return text([...hits.map((h) => line(h.entry)), '', `Best hit in full (other hits: toolbox_get <name>):`, '', describeEntry(hits[0].entry)].join('\n'));
    }

    if (name === 'toolbox_catalog') {
      if (typeof args.kind === 'string' && !(KINDS as readonly string[]).includes(args.kind)) {
        return text(`Unknown kind "${args.kind}". Use one of: ${KINDS.join(', ')}.`, true);
      }
      const kind = args.kind as string | undefined;
      const entries = catalog.entries.filter((e) => !kind || e.kind === kind);
      if (catalog.entries.length === 0) return text(emptyText());
      const out = entries.length ? entries.map((e) => `${line(e)} [${e.kind}]`) : [`No entries of kind ${kind}.`];
      if (errorLines().length) out.push('', 'Errors:', ...errorLines());
      return text(out.join('\n'));
    }

    if (name === 'toolbox_get') {
      const wanted = typeof args.name === 'string' ? args.name : '';
      const e = find(wanted);
      if (!e) {
        const near = search(catalog.entries, wanted.replace(/^tb_/, ''), 3).map((h) => line(h.entry));
        return text([`No entry named "${wanted}".`, ...(near.length ? ['Nearest:', ...near] : [])].join('\n'), true);
      }
      return text(describeEntry(e));
    }

    const entry = listed().find((e) => toolName(e.name) === name);
    if (!entry || opts.mode !== 'tools') return text(`Unknown tool: ${name}`, true);
    const r = renderCall(entry, args);
    return text(r.isError ? r.text : withSkillSource(entry, r.text), r.isError);
  });

  // Watching only sends list_changed; requests check the folder themselves.
  const toolsDir = join(opts.dir, 'tools');
  let watcher: FSWatcher | undefined;
  let watchedId: string | undefined;
  let timer: NodeJS.Timeout | undefined;
  let recheck: NodeJS.Timeout | undefined;
  const folderId = (): string | undefined => {
    try {
      const s = statSync(toolsDir, { bigint: true });
      return s.isDirectory() ? `${s.dev}:${s.ino}:${s.birthtimeNs}` : undefined;
    } catch {
      return undefined;
    }
  };
  const detach = () => {
    watcher?.close();
    watcher = undefined;
    watchedId = undefined;
  };
  const notifySoon = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      attach();
      refresh();
      server.sendToolListChanged().catch(() => {});
    }, WATCH_DEBOUNCE_MS);
  };
  /** Watch the folder that is there now. True when it is another folder than before, or gone. */
  const attach = (): boolean => {
    const id = folderId();
    if (id === watchedId) return false;
    detach();
    if (id === undefined) return true;
    try {
      const w = watch(toolsDir, notifySoon);
      w.on('error', () => {
        if (watcher !== w) return;
        detach();
        notifySoon();
      });
      watcher = w;
      watchedId = id;
      return true;
    } catch {
      return false; // the next recheck tries again
    }
  };
  const stopWatch = () => {
    if (timer) clearTimeout(timer);
    if (recheck) clearInterval(recheck);
    timer = undefined;
    recheck = undefined;
    detach();
  };
  if (opts.watch && opts.dir) {
    attach();
    // A watcher cannot see its folder appear or be replaced.
    recheck = setInterval(() => {
      if (attach()) notifySoon();
    }, WATCH_RECHECK_MS);
    recheck.unref();
  }
  const userClose = server.close.bind(server);
  server.close = async () => {
    stopWatch();
    await userClose();
  };
  server.onclose = stopWatch;
  return server;
}
