---
name: tokeneconomizer
description: >
  Apply Microsoft TokenEconomizer's three cost-control mechanisms (micro-skills,
  tool/context pruning, and failure-loop intervention) to ShareTexts coding
  sessions, and install or configure the upstream TokenEconomizer plugin per
  project with free settings only. Use at session start for multi-step work,
  when setting up Claude Code / Codex / Copilot CLI / Pi for ShareTexts, or
  when a session is repeating failing commands or burning context.
---

# TokenEconomizer for ShareTexts

Adapted from [microsoft/TokenEconomizer](https://github.com/microsoft/TokenEconomizer) (MIT, reviewed at `7993da53b42288263e2837c96707a2fc30f90066`).

Upstream TokenEconomizer is a Python 3.10+ stdlib-only coding-agent hook plugin for **Claude Code**, **Codex**, **GitHub Copilot CLI**, and **Pi** (plus experimental Cursor, opencode, Grok Build, Hermes, Antigravity, and Factory Droid). **Devin is not a native hook host** in upstream `tokeneconomizer/plugin/hosts.py`. This skill both:

1. Applies TokenEconomizer's three mechanisms directly to ShareTexts right now (works in Devin and every other agent).
2. Documents the exact **free, project-scoped** install and config for agents that support upstream hooks, without touching global settings or sharing private data.

---

## 1. Micro-skills: verified ShareTexts facts (skip re-discovery)

Upstream micro-skills inject verified repository facts at session start so sessions stop paying to rediscover the same setup failures. Keep these facts in mind before running commands in ShareTexts:

- **Shell / Node**: in non-interactive shells, source `/home/ubuntu/.nvm/nvm.sh` before `npm` or `git push` hooks if `node`/`npm` is missing from `PATH`.
- **Typechecking**: use `npm run lint && npm run worker:typecheck` (not bare `tsc`).
- **Never hit the production Worker** (`*.workers.dev`, free-tier daily Durable Object quota). Run the local emulator with `node scripts/start-ci-worker.mjs` (port `8787`) and build/serve with `VITE_CI_LOCAL_WORKER=1 VITE_SIGNALING_URL=http://localhost:8787`. Never deploy a build made with `VITE_CI_LOCAL_WORKER=1`.
- **Production server reloads**: `npm start` loads `dist/server.cjs` once. Rebuild (`npm run build`) and restart the server after edits, or stale CSP hashes will fail checks.
- **Local Worker rate limits**: `/ws`, `/lobby`, `/space-ws`, and `/api/event` share loopback per-IP quotas. Run network/browser suites serially and call `node scripts/start-ci-worker.mjs --restart` between independent suites instead of relaxing limits.
- **Pre-push hook**: `.githooks/pre-push` runs `npm run verify:bundle`, plus `npm run verify:layout` whenever `src/` or `public/` changes. Docs/skills-only pushes skip the layout gate.
- **Fast local iteration**: run targeted checks (`npm run verify:fast` or the relevant `node scripts/verify-*.mjs`) before the full multi-suite CI matrix.

---

## 2. Tool and context pruning (load only what this task needs)

Upstream tool pruning stops sending definitions for tools a repository never uses. Apply the same discipline to ShareTexts' skills, files, and checks:

- **Load only task-relevant skills**: ShareTexts ships 60+ skills under `.claude/skills/`. Pick only the rows in `docs/design-playbook/REFERENCES.md` that match your task; never bulk-read `.claude/skills/`.
- **Keep `AGENTS.md` and prompts lean**: do not duplicate long docs into `AGENTS.md`; link to the canonical file instead.
- **Narrow reads and searches**: search with `rg`/grep and read targeted line ranges instead of dumping large bundles, lockfiles, or generated assets into context.
- **Scope verification to what changed**: run `npm run lint && npm run worker:typecheck` and the specific `verify:*` script for the area you touched while iterating; run the full `AGENTS.md` gate before opening or merging a PR.

---

## 3. Failure-loop guard (break stuck retries early)

Upstream's loop guard watches for repeated failures in a single prompt-turn and injects a redirect instead of letting the agent spin. Follow this rule manually in any agent without native hooks:

- **3-strike redirect**: if the same command, test, or edit fails **3 times in a row** without a new root-cause hypothesis or meaningful change in the error, **stop retrying**.
- **Switch approach**: read the failing script's source, inspect the exact environment/port/state (for example, stale `dist/server.cjs`, leftover Worker on `8787`, or exhausted loopback quota), and form a different hypothesis before running it again.
- **Never mask failures**: do not weaken thresholds, skip gates, or relax rate limits to escape a loop.

---

## 4. Installing the upstream hook plugin (free, project-scoped)

Only needed if you run **Claude Code**, **Codex**, **GitHub Copilot CLI**, or **Pi** locally on ShareTexts (requires Python 3.10+ on `PATH`, no extra API key):

### Claude Code
```sh
git clone https://github.com/microsoft/TokenEconomizer.git /path/to/TokenEconomizer
claude plugin marketplace add /path/to/TokenEconomizer
claude plugin install tokeneconomizer@tokeneconomizer
```
Then inside Claude Code in the ShareTexts checkout:
```text
/tokeneconomizer:status
/tokeneconomizer:toolprune refresh-catalog
```

### Codex
```sh
git clone https://github.com/microsoft/TokenEconomizer.git /path/to/TokenEconomizer
codex plugin marketplace add /path/to/TokenEconomizer
codex plugin add tokeneconomizer@tokeneconomizer
```
Start `codex` in ShareTexts, approve the folder and hooks, restart, and run `$tokeneconomizer:status`.

### Copilot CLI / Pi
- **Copilot CLI**: `copilot plugin marketplace add /path/to/TokenEconomizer && copilot plugin install tokeneconomizer@tokeneconomizer`, then `/tokeneconomizer:status` and `/tokeneconomizer:toolprune refresh-catalog`.
- **Pi**: `pi install git:github.com/microsoft/TokenEconomizer`, then `/te status`.

### Recommended free, project-scoped settings (no `--global`)
Run inside the ShareTexts checkout (omit `--global` so settings apply only to ShareTexts):

```text
/tokeneconomizer:config set microskills=envfacts toolprune=propose loopguard=off
```

- `microskills=envfacts`: learns repository facts with **zero extra model calls** (no proposer LLM spend).
- `toolprune=propose`: proposes unused-tool deny lists for review instead of silently editing project settings; apply with `toolprune apply` or undo with `toolprune restore`.
- `loopguard=off`: avoids paid judge side-calls; turn on (`loopguard=nudge`) only if you want your agent's own plan to run the stuck-turn judge.

TokenEconomizer stores its local state in `~/.tokeneconomizer` and writes project-local deny lists to `.claude/settings.local.json`, `.codex/config.toml`, or `.github/copilot/settings.local.json` (all gitignored in ShareTexts).
