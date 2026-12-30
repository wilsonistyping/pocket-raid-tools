# Agent replays

Use Node 22.18 or later and a checkout with project history. Run `pnpm install --frozen-lockfile` from the repository root first. In Windows PowerShell use `pnpm.cmd`. No WCL account is required.

~~~sh
node scripts/agent-eval/run.mjs --list
node scripts/agent-eval/run.mjs
node scripts/agent-eval/run.mjs --stage astra --cases roar-forms
~~~

The first command lists cases and their sources. The second checks known failures and fixes without starting an agent. The third writes an example under `.cache/agent-eval/`. Open `prompt.md`, `system.md` and `workspace/` to inspect what the agent gets. Live runs start fresh from the definitions.

`pnpm test` includes the log checker and paired scoring tests, which work in a shallow checkout. `pnpm test:agents` runs the full local suite, including historical project code, grader checks and tool probes. Windows probes need ripgrep, Corepack and a cached pnpm installation. They leave the execution policy alone.

To check the Back and phone review answers against the original tests, run `node scripts/agent-eval/route-replay.mjs`. It needs `tar` and the pinned dependencies in the local pnpm store. It extracts three revisions into temporary directories, runs the untouched app first, then breaks one behavior at a time. A timeout or unrelated failure fails the replay.

## Live comparison

Live runs send the selected inputs to the provider and use its allowance. Use trusted cases without secrets. The default comparison uses the original guides and the current project files. It leaves out held-back cases until you select them.

~~~sh
node scripts/agent-eval/run.mjs --live astra --cases package-manager --repeat 3
node scripts/agent-eval/run.mjs --live claude --cases roar-forms,infusion-targets
node scripts/agent-eval/run.mjs --live claude --host-shell --cases isolated-pillow --repeat 5 --jobs 5
node scripts/agent-eval/run.mjs --live astra --split holdout --repeat 5 --jobs 3 --timeout 420
node scripts/agent-eval/report.mjs RUN_DIRECTORY
node scripts/agent-eval/report.mjs RUN_DIRECTORY --regrade --json
~~~

Replace `RUN_DIRECTORY` with the path printed at launch. `--json` exports paired scores without answers, prompts or tool arguments. `--regrade` applies the current checks to saved edits and tool evidence offline. It keeps the original scores and refuses changed prompts, fixtures or splits. A change to how the CLI captures evidence needs a new run.

- `astra` runs Codex CLI with `gpt-6.3-astra` and persistent effort. It requires ChatGPT sign-in and a CLI with [permission profiles](https://developers.openai.com/codex/permissions/). Windows requires the MXC sandbox. The agent can write to the trial directory. Commands get minimal runtime reads, read-only access to the Corepack cache on pnpm cases, and no network.
- `claude` runs Claude Code directly with Opus and medium effort. `--model` and `--effort` change that. It requires a first-party Max login. Restricted mode allows the file tools and skills in the profile and skips personal settings. For a hard spending cap, disable [usage credits](https://support.claude.com/en/articles/12429409-manage-usage-credits-for-paid-claude-plans) before launch. The runner stops concurrent trials on a rejection or [overage warning](https://code.claude.com/docs/en/agent-sdk/typescript#sdkratelimitevent). Requests already sent can count.
- `--host-shell` adds Bash and PowerShell to `claude` trials and includes the shell cases. These commands run as you, with no sandbox. Tokens are removed from the environment and commands such as `git push`, `gh` and `curl` are denied, which excludes the trial.
- Both guides are present. Codex discovers `AGENTS.md`. Restricted Claude gets `CLAUDE.md`, matching frontend rules and a local skill plugin explicitly. The profile adds to the CLI's built-in instructions.
- Use `--split all` for the full suite. `--timeout` limits each trial in seconds, with a default of 180. Allow more time for full source edits. `--until` takes an ISO timestamp with the time zone for a batch cutoff.

## Changes

[Profiles](profiles.json) select a Git revision or the working tree, extra project files, skills, Claude tools, Claude settings and an optional [system prompt](system.md). Prompt paths are relative to this directory. The agent sees project files from the chosen revision and the current prompt file.

To compare drafts, copy the profiles to `.cache/profiles.json`. Duplicate `project` as `previous` and set its `ref` to a commit hash. Pass `--config .cache/profiles.json --profiles previous,project`. Change one input at a time to isolate its effect.

| Profile | Guides and project files | Extra prompt |
| --- | --- | --- |
| `baseline` | Pinned before the fixes | Off |
| `prompt` | Same revision | On |
| `project` | Working tree with the evidence skill and log checker | Off |
| `working` | Same working tree | On |

Add a case to a module in [cases](cases/). Start with the smallest inputs that still exhibit the failure. A `files` value can be text or `{ ref, path }` for a Git blob. Record the source and identify reconstructed or transfer cases. Keep private traces outside Git.

- `prompt` and `files` are visible to the agent. `bad` and `good` are offline controls.
- `grade` checks the answer and files. Optional `actions` checks the tool record. `symptom` identifies the specific old failure. An unrelated error should fail without matching that signature.
- [Full seed edits](cases/source.mjs) use the original TypeScript and reference generator. The host compares the seed, other exports and generated reference separately against the pinned fix. A different implementation may need review. Only trusted fixtures run in the offline tests.
- `processCheck` marks a recoverable tool error. A recovered run satisfied every other check.
- Use `dev` to tune and reserve `holdout` for the final comparison. Once a case informs a change, use a fresh case to check transfer.

## Scores

A pass requires every check. Recurrences match the old failure. Other failures miss a different check. The outcome and tool columns show their own denominators. Tool checks cover recorded command forms and can miss custom wrappers. A recovered error can still have a correct outcome.

Only completed pairs of the same case and repetition count. Provider errors, denied or incomplete tool calls and unavailable environments stay outside the score. A win means only the second profile passed, a loss means only the first passed. Repetitions of a case measure consistency on that task.

Live exit codes are `0` for all passes, `1` for a scored failure and `2` for an incomplete batch. Inspect the run's `manifest.json`, `summary.json` and individual records locally. The manifest freezes the inputs and fingerprints the grader. Records include commands, answers and edits. Keep the directory private.

For a saved combined log, `node scripts/check-output.mjs LOG_FILE` reports line numbers and diagnostic types even if the final command succeeded. It accepts stdin too. A clean scan alone cannot tell you whether a test or search ran.
