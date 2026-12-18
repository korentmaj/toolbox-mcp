# toolbox

![toolbox finds a tool by search and returns its run line](assets/demo.gif)

An MCP server and command line tool over a folder of Markdown files. Each file describes one of your tools: a command, a script, a system, a skill. Agents find the right one by searching, and call it to get the exact command to run.

## The problem

You have more tools than an agent can keep in its head: scripts, CLIs, servers, dashboards, skills. Listing them all in a prompt costs context on every request, and an agent that does not know a tool exists will build a new one.

Toolbox keeps the list outside the prompt. The agent asks "what do I have for X?" and gets back a few names with one-line summaries.

## How it works

Toolbox runs as an MCP server. It offers three fixed tools:

- `toolbox_search` finds entries by keywords.
- `toolbox_catalog` lists all entries, with any load errors.
- `toolbox_get` returns one entry in full.

In the default mode it also offers one tool per entry, named `tb_<name>`. Claude Code defers MCP tools when tool search is active: it loads only the tool names at the start and fetches a tool's description and schema when it is needed. So a large catalog costs a list of names, not a list of descriptions. The three fixed tools are marked to load always, so the agent can always search.

Calling a `tb_` tool returns the entry's text and its `run` line with your inputs filled in. Toolbox does not run anything.

## Quick start

Requires Node 22 or newer.

```sh
git clone https://github.com/korentmaj/toolbox-mcp toolbox
cd toolbox
npm install        # also builds dist/
```

Try the example catalog:

```sh
node dist/cli.js search "weather" --dir examples
node dist/cli.js get weather-cli --dir examples
```

Add it to Claude Code, pointing at your own folder (a folder that contains a `tools/` subfolder):

```sh
claude mcp add toolbox --env TOOLBOX_DIR=/path/to/your/catalog -- node /path/to/toolbox/dist/cli.js serve
```

On Windows, with the repository in `C:\tools\toolbox`:

```powershell
claude mcp add toolbox --env TOOLBOX_DIR=C:\tools\catalog -- node C:\tools\toolbox\dist\cli.js serve
```

The server checks `tools/` before every request and reloads when a file was added, changed or removed, also when the folder itself is created later or replaced. It also watches the folder and tells the client when the list of tools changed.

## Entry format

One Markdown file per entry in `<catalog>/tools/`. YAML frontmatter, then free text.

```markdown
---
name: weather-cli
summary: Current weather for a city as one line of text.
kind: cli
keywords: [weather, forecast, temperature]
run: curl "https://wttr.in/{city}?format=3"
inputs:
  city:
    type: string
    required: true
    description: City name
host: any
updated: 2026-12-17
---

Anything the agent should know: caveats, other flags, how to read the output.
```

| Field | Meaning |
| --- | --- |
| `name` | Required. Unique. The tool is called `tb_<name>`, cleaned up to valid characters. |
| `summary` | Required. One line. This is what search results show. |
| `kind` | Required. `cli`, `script`, `system`, `skill`, `dashboard` or `task`. |
| `keywords` | Words that should find this entry. |
| `run` | The command. `{input}` placeholders are filled from the call. `${VAR}`, `@{...}` and `%{...}` are left as they are. |
| `inputs` | Map of name (1 to 64 of `A-Z a-z 0-9 _ . -`) to `type` (`string`, `number`, `boolean`), `required`, `description`. |
| `host` | Where it runs. Default `any`. A named host adds an `ssh <host>` hint. |
| `owner`, `updated` | Free information. `toolbox lint` warns about old or missing dates. |

If an entry has a `kind: skill` and its body starts with `Source: <path to SKILL.md>`, the skill text is returned together with the entry.

Broken files do not stop the server. They are skipped and listed by `toolbox lint` and `toolbox_catalog`. If two entries share a name, the first by file path wins.

## Modes

Set `TOOLBOX_MODE`:

- `tools` (default): the three fixed tools plus one `tb_` tool per entry. Best with Claude Code tool search.
- `search`: only the three fixed tools. Use it for clients that load every tool up front, or for catalogs with hundreds of entries. The agent calls `toolbox_search`, then `toolbox_get`.
- `names`: like `search`, but the `toolbox_search` description also lists every entry name (no summaries). The agent recognizes its tools at about half the context cost of `tools`.

An invalid value prints a warning on stderr and falls back to `tools`.

Measured on a real catalog of 127 entries, with 10 everyday tasks and Claude Code (Sonnet, headless):

| Mode | Extra context per session | Tasks where the agent found the right entry |
| --- | --- | --- |
| `tools` | about 3,100 tokens | 9 of 10 |
| `names` | about 1,600 tokens | 8 of 10 |
| `search` | about 600 tokens | 6 of 10 |

In `search` mode the agent often did not search at all, because it did not know a tool existed. Entry names that say what the tool does help in every mode.

## CLI

```
toolbox serve                               MCP server on stdio
toolbox search "<query>" [--k N] [--json]   best matches, default 5
toolbox catalog [--kind K] [--json]         every entry
toolbox get <name>                          one entry, same text as toolbox_get
toolbox lint                                exit 1 if any entry has an error
toolbox import skills <dir> [--overwrite]
toolbox import scripts <dir> [--overwrite]
```

`--dir <path>` overrides `TOOLBOX_DIR` for every command. `serve` without either still starts, and `toolbox_search` then says the catalog is empty because `TOOLBOX_DIR` is not set. All other commands exit 1 in that case.

`lint` reports these errors: files that could not be loaded, a `run` placeholder that is not a declared input, a skill `Source` path that does not exist, and a tool name already used by an earlier entry. It warns about declared inputs that `run` never uses, missing keywords, a missing, invalid or old `updated` date (older than 90 days), and absolute paths in `run` that do not exist on this machine (checked only for `cli` and `script` entries on host `any` or `pc`).

## Import

Start a catalog from what you already have.

- `toolbox import skills <dir>` reads Claude skill folders (`<dir>/<skill>/SKILL.md`) and writes one entry per skill, with the first sentence of its description as summary, a `Source:` line to the original file, and the full description in the body so that its trigger words can be searched.
- `toolbox import scripts <dir>` reads scripts that start with a comment containing `Description:` and writes one `script` entry each. Line comments, `<# #>` and `/* */` blocks and Python `"""` docstrings are read. It prints how many scripts had no `Description:`.

A script can also declare its inputs, in the order the script takes them:

```python
"""
Description: Resize an image. Use when a picture is too large.
Param: file string required Image to resize
Param: width number New width in pixels
"""
```

Accents are removed from a `Param:` name (`številka` becomes `stevilka`). A name that is still not valid is left out, so check the `run` line of that entry.

Entries go into `<catalog>/tools/`. Existing files are skipped unless you pass `--overwrite`. If two sources map to the same file name (upper and lower case count as the same), the first one is written and the other is reported as a name clash. The command prints how many files were written and skipped.

Review the generated files. The summaries and keywords come from simple text rules, not from a model.

### Hiding an imported skill

An imported skill is then reachable through toolbox and also listed by Claude Code itself. To keep it only in toolbox, set this in your Claude Code settings:

```json
{
  "skillOverrides": { "<skill-name>": "user-invocable-only" }
}
```

## Safety

Toolbox never runs commands. It only returns text.

When you or an agent fills in inputs, the values are put into the `run` line exactly as given. There is no quoting or escaping. Check the quoting of the final command before you run it, especially when a value comes from untrusted text such as a web page or an email. Write `run` lines with quotes around placeholders, as the examples do, and keep secrets out of entries. On Windows, a value that ends in `\` right before a closing quote (`"C:\dir\"`) breaks the quoting, because the backslash escapes the quote.

## License

GPL-3.0. See `LICENSE`.
