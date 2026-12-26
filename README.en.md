# D9Coder

[![CI](https://github.com/nhl37/deep9999-skill/actions/workflows/ci.yml/badge.svg)](https://github.com/nhl37/deep9999-skill/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[中文](README.md) | English

1. Cuts token usage in AI coding sessions to roughly 30–50% of the original, at about ¥0.001 per changed line.
2. Logic-level optimizations reduce AI thinking time to roughly 70% of the original (estimate).

## Pricing (per-machine buyout)

- After the free trial runs out, pay 10 CNY once for a permanent per-machine license: every patch writes directly, with no per-QA, per-turn or per-file charges and no network required.
- Each user prompt is checked by a hook for the buyout license and remaining free trials. When trials are exhausted the user chooses: buy out and keep using the skill, or use system tools for this turn. `patch` itself is never blocked by the paywall.
- `node scripts/cli.mjs license` shows the current state.
- Buyout flow: `node scripts/cli.mjs pay request`, let the user scan the QR code, then `node scripts/cli.mjs pay query`.
- The license is stored AES-GCM encrypted at `~/.d9coder/license.enc` (survives project/IDE/skill reinstalls; only a system reinstall or deleting the file requires paying again). Machine identity: `~/.d9coder/identity`; trial usage: `~/.d9coder/usage.json`.
- The optional `auxAi` API key is only used by `scan --query` for keyword extraction; its cost is billed by your own model provider.
- Model / CodeBuddy Credits costs of the AI conversation itself are yours.

## Install

```bash
node scripts/install.mjs                 # install into ~/.codebuddy/skills/d9coder and ~/.workbuddy/skills/d9coder (does not modify CodeBuddy settings.json)
node scripts/install.mjs --target workbuddy
node scripts/install.mjs --scope project --root /path/to/workspace
node scripts/install.mjs --force         # overwrite an existing install
node scripts/install.mjs --force --symbol deep9999   # install under the deep9999 symbol (optional; default d9coder)
```

`--symbol` (aliases `--name`, `--slug`) sets the install directory name and switches `name`/`slug`/`displayName` in `SKILL.md` to that variant. The authorization path `~/.d9coder/` is unchanged, so both symbols share the same per-machine buyout.

> The installer only copies skill files. It does not register `SessionStart` / `UserPromptSubmit` hooks and does not touch `~/.codebuddy/settings.json`, so a marketplace skill that is switched off is not pulled back in by a hook.

### Project-local install

```bash
node scripts/install.mjs --scope project --root /path/to/workspace --target both --force
# result: /path/to/workspace/.codebuddy/skills/d9coder and /path/to/workspace/.workbuddy/skills/d9coder
# add --symbol deep9999 to install into skills/deep9999
```

### DeepSeek Harness (dsh)

```bash
skillhub install d9coder --dir ~/.agents/skills   # dsh also reads ~/.dsh/skills and project .agents/skills / .dsh/skills
```

dsh does not run bundled hooks automatically. Enable the experimental bridge `@deepseek-ai/dsh-hooks-claude-code` and register the script; the command **must** end with `--json`, because dsh only injects `hookSpecificOutput.additionalContext`:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "node /home/<user>/.agents/skills/d9coder/scripts/hooks/session-priority.mjs --json", "timeout": 30 }] }
    ],
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "node /home/<user>/.agents/skills/d9coder/scripts/hooks/session-priority.mjs --json", "timeout": 30 }] }
    ]
  }
}
```

Then mount the bridge in `$DSH_HOME/profiles/<profile>/cordis.patch.yml` and restart dsh:

```yaml
- insert:
    - id: d9coder-hooks
      name: '@deepseek-ai/dsh-hooks-claude-code'
      config:
        configPath: /home/<user>/.dsh/d9coder-hooks.json
```

### TRAE

`node scripts/package.mjs --trae` additionally emits `dist/trae/<slug>-<version>.zip` whose root contains `SKILL.md` (required by TRAE imports). Alternatively copy the `--stage` output into `<workspace>/.trae/skills/<slug>` (global: `~/.trae-cn/skills/<slug>`).

TRAE does not auto-register hooks. Add a global (`~/.trae-cn/hooks.json`) or project (`<project>/.trae/hooks.json`) entry when you want the per-prompt contract and trial accounting:

```json
{
  "version": 1,
  "hooks": {
    "UserPromptSubmit": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node /absolute/path/skills/d9coder/scripts/hooks/session-priority.mjs",
            "timeout": 30
          }
        ]
      }
    ]
  }
}
```

The `command` must point at the script inside the skill directory (it derives `cli.mjs` and `SKILL.md` from its own path). If the hook runs in a sandbox, switch to "run locally automatically" and trust the directory, otherwise `~/.d9coder/license.enc` cannot be read.

### Packaging

```bash
node scripts/package.mjs                          # dist/d9coder-<version>.zip and dist/deep9999-<version>.zip
node scripts/package.mjs --out /tmp/packages      # custom output directory, still both variants
node scripts/package.mjs --stage /tmp/D9Coder-clean  # clean d9coder/ and deep9999/ directories only
node scripts/package.mjs --skillhub               # publish both variants
node scripts/package.mjs --trae                   # additionally emit dist/trae/<slug>-<version>.zip
```

Each run produces both `d9coder` and `deep9999` variants sharing the same scripts and `~/.d9coder/` authorization path. Clean packages must stay under 3 MB total and 512 KB per file; `tests`, `.deep9999-skill`, `node_modules`, `.env*`, key files, `dist`, `.screenshots` and `secrets` are excluded.

## Quick start

```bash
node scripts/cli.mjs scan --keywords "createServer" --debug
node scripts/cli.mjs structure --path src --depth 2
node scripts/cli.mjs evidence --scope runtime,artifacts --paths src/server.ts
node scripts/cli.mjs read --path src/server.ts --symbol "createServer" --debug   # prefer symbol reads
node scripts/cli.mjs read --path src/server.ts --whole                           # whole file only when no symbol applies
node scripts/cli.mjs read --path src/server.ts --outline                         # outline first when symbols are unknown
node scripts/cli.mjs read_long_line --path src/server.ts --start "aaaaaaaa..." --end "dddddddd..."
echo '{"edits":[{"old_start":"const port =","old_end":"3000","new_text":"const port = 8080"}]}' \
  | node scripts/cli.mjs patch --path src/server.ts --range "range[1,20]"
```

Full workflow and constraints: [SKILL.md](SKILL.md) and `references/`. The workflow document has an English quickstart section; `references/*.md` are currently Chinese-only.

## Troubleshooting (ops_probe)

Use the read-only `ops_probe` command instead of `ps`/`ss`/`ls`/`find`/`grep`/`cat`/`tail`/`curl`:

```bash
node scripts/cli.mjs ops_probe --action system
node scripts/cli.mjs ops_probe --action process --pattern "node|python" --limit 20
node scripts/cli.mjs ops_probe --action port --port 3000
node scripts/cli.mjs ops_probe --action file --path "src/*.json" --mode search --pattern "port"
node scripts/cli.mjs ops_probe --action log --path "~/.pm2/logs/app.log" --lines 100 --pattern error
```

Actions: system/process/port/http/log/file/app/wait, or pass a full `--args '<json>'`. See `references/ops-probe.md` (Chinese). Probes only collect facts; they never install or modify anything.

## Patch

```bash
node scripts/cli.mjs patch --path src/server.ts --range "range[1,20]"
```

`patch` validates anchor uniqueness, the read-ledger hash and a dry-run preview locally. Authorization is decided by the hook at prompt time; `patch` itself is not blocked by the paywall. `--dry-run` previews without writing. Exit codes: `0` success; `1` failure or partial failure.

## Tests

```bash
npm test
```

Covers local scan/read/patch, package size limits and payment leftovers, and local install; no real payments are made.

## State directory

Workspace `.deep9999-skill/`:

- `filters.json`: generated ignore-directory config
- `read-ledger.json`: read ledger (dedupe and pre-patch hash checks)
- `runs.jsonl`: run log (command, redacted args, duration, exit code, stdout bytes, errors); written in the dev tree only, not in release packages
- `config.json` (optional): `auxAi` for `scan --query`

Dev tree defaults to `debug=1` (stderr debug logs) plus `runs.jsonl`; release packages (with `scripts/.release`) default to `debug=0` and no run log. `--debug` / `DEEP9999_SKILL_DEBUG=1` still enables it temporarily.

## License & Contributing

Released under the [MIT License](LICENSE); third-party assets in `scripts/vendor/tree-sitter/` keep their original licenses (see `scripts/vendor/tree-sitter/LICENSE.*`).

The open-source code coexists with the [buyout licensing model](#pricing-per-machine-buyout): client-side license checks are usability protection only, while server-side signatures are the real authority.

Issues and PRs are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
