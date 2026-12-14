---
name: tokeneconomizer
description: >
  Limited project guidance adapting Microsoft TokenEconomizer's three
  cost-control practices (micro-skills, tool/context pruning, and failure-loop
  discipline) to ShareTexts coding sessions, without native automatic hooks or
  global settings changes. Use at session start for multi-step ShareTexts work
  or when a session is repeating failing commands or burning context.
---

# TokenEconomizer for ShareTexts (project guidance)

Adapted from [microsoft/TokenEconomizer](https://github.com/microsoft/TokenEconomizer) (MIT, reviewed at `7993da53b42288263e2837c96707a2fc30f90066`).

**Scope and limits:** Upstream TokenEconomizer is a Python 3.10+ stdlib-only hook plugin for Claude Code, Codex, GitHub Copilot CLI, and Pi (plus experimental hosts). **ShareTexts has no native TokenEconomizer hook integration, and Devin is not a supported upstream host** (`tokeneconomizer/plugin/hosts.py`). This skill is **limited project guidance only** — it installs no automatic hooks, adds no third-party agent directives, and makes no global settings changes. Instead, it:

1. Applies TokenEconomizer's three cost-control practices manually to ShareTexts right now (in Devin or any other agent).
2. Documents non-global, free-only options if a developer separately chooses to run upstream TokenEconomizer locally.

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

## 4. Optional local upstream plugin (non-global, free settings)

ShareTexts does not install or activate upstream TokenEconomizer hooks automatically. Upstream's `claude plugin install`, `codex plugin add`, `copilot plugin install`, and `pi install` commands register **user-wide** hooks that also run in other repositories; do not run those if you want changes restricted to ShareTexts.

To try the upstream plugin for a **single Claude Code session only** (no global install, requires Python 3.10+ on `PATH`, no extra API key):

```sh
git clone https://github.com/microsoft/TokenEconomizer.git /path/to/TokenEconomizer
claude --plugin-dir /path/to/TokenEconomizer/plugin
```

If you already run upstream TokenEconomizer locally on a supported host, keep its ShareTexts configuration repo-scoped (omit `--global`) and free of extra model calls using that host's exact command:

- **Claude Code / Copilot CLI**: `/tokeneconomizer:config set microskills=envfacts toolprune=propose loopguard=off`
- **Codex**: `$tokeneconomizer:config set microskills=envfacts toolprune=propose loopguard=off`
- **Pi**: `/te config set microskills=envfacts toolprune=propose loopguard=off`
- **Shell (zero model turn)**: `"${TOKENECONOMIZER_HOME:-$HOME/.tokeneconomizer}/bin/te" --host <claude|codex|copilot|pi> config set microskills=envfacts toolprune=propose loopguard=off`

What those free, repo-scoped settings do:

- `microskills=envfacts`: learns repository facts with **zero extra model calls** (no proposer LLM spend).
- `toolprune=propose`: proposes unused-tool deny lists for review instead of editing project settings automatically; apply with `toolprune apply` or undo with `toolprune restore`.
- `loopguard=off`: avoids paid judge side-calls; turn on (`loopguard=nudge`) only if you want your agent's own plan to run the stuck-turn judge.

TokenEconomizer writes project-local deny lists to `.claude/settings.local.json`, `.codex/config.toml`, or `.github/copilot/settings.local.json` (all gitignored in ShareTexts).
