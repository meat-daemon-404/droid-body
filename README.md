# droid-body

[![CI](https://github.com/meat-daemon-404/droid-body/actions/workflows/ci.yml/badge.svg)](https://github.com/meat-daemon-404/droid-body/actions/workflows/ci.yml)
[![Live Trajectory Viewer](https://img.shields.io/badge/Live%20Viewer-GitHub%20Pages-3ecf8e?logo=githubpages&logoColor=white)](https://meat-daemon-404.github.io/droid-body/)

Zero-dependency, local-first **Decoupled Android / Emulator Body Runtime** for local coding agents.

**Live Interactive Trajectory Viewer:** [https://meat-daemon-404.github.io/droid-body/](https://meat-daemon-404.github.io/droid-body/) · [3×3 Matrix Scorecard](https://meat-daemon-404.github.io/droid-body/matrix.html) · [Matrix JSON](https://meat-daemon-404.github.io/droid-body/matrix-scorecard.json) · [Matrix Self-Diff MD](https://meat-daemon-404.github.io/droid-body/matrix-self-diff.md) · [Dry-Run ADB Script](https://meat-daemon-404.github.io/droid-body/send-status-note.dryrun.adb.sh) · [Sample Trajectory JSON](https://meat-daemon-404.github.io/droid-body/ui-drift-resilience.trajectory.json)

`droid-body` turns fragile LLM screen-clicking loops into deterministic, auditable workflows:

1. **Record-Once UI-Tree Skill Compiler** — parses real Android `uiautomator dump` XML hierarchies and compiles recorded action traces into reusable `.skill.json` workflows with ordered multi-strategy selector chains (`resource-id -> content-desc -> exact-text -> fuzzy-neighbor`).
2. **Self-Healing Selector Fallback** — when an app redesign breaks primary selectors (simulate live with **Mutate App UI v2**), scores live UI-tree candidates across semantic synonyms, `resource-id` tokens, widget class role, interaction flags, spatial proximity, and sibling context to propose a healed target with confidence score & diff proof (plugs optionally into any OpenAI-compatible VLM/LLM endpoint with automatic offline heuristic fallback).
3. **Deterministic HITL Approval Gate + SHA-256 Audit Ledger** — intercepts high-risk actions (`payment`, `destructive`, `outbound`, `permission`, `credential` / native password fields) for explicit human Approve / Deny and records every event in a tamper-evident SHA-256 hash-chained ledger.

Pure **Node.js 20/24 ESM + vanilla HTML/CSS/JS**. **0 external npm dependencies. 0 external CDNs.**

## Control Console

### Baseline UI v1 — Accessibility Bounds Overlay, UI Tree, HITL Gate & SHA-256 Ledger
![droid-body control console](artifacts/droid-body-console.png)

### Mutated App UI v2 — Live Self-Healing Diff Proof (94% Confidence)
![droid-body self-healing diff](artifacts/droid-body-heal-v2.png)

### v3.0 Zero-CDN Interactive Trajectory Viewer — Scrubber, SVG Viewport Replay & Budget Gate
![droid-body trajectory viewer](artifacts/trajectory-viewer-en.png)

### v3.1 Multi-Scenario × Multi-Preset Matrix Scorecard (3 × 3 = 9 Deterministic Evaluations)
![droid-body matrix scorecard](artifacts/matrix-scorecard-en.png)

## Quick Start

```bash
# Run the interactive local control console + REST API + MCP server
node src/cli.js serve --port 4173

# Run all unit & integration tests (Node 20/24)
node --test test/*.test.js
```

Open `http://127.0.0.1:4173` in your browser.

## CLI

```bash
# Compile the demo trace into a deterministic .skill.json workflow
node src/cli.js compile --out skills/send-status-note.skill.json

# Replay against baseline UI v1 (or mutated UI v2 to trigger self-healing)
node src/cli.js replay
node src/cli.js replay --mutate

# Propose a self-healed target + diff proof after UI v2 drift
node src/cli.js heal --demo
node src/cli.js heal --demo --json

# Verify every SHA-256 link in the audit ledger
node src/cli.js audit
node src/cli.js audit --json

# v3.0: Run closed-loop mock Android world simulator + export trajectory JSON & zero-CDN HTML viewer
node src/cli.js simulate --scenario ui-drift-resilience --seed 42 --out artifacts/ui-drift-resilience.trajectory.json --html artifacts/trajectory-viewer.html
node src/cli.js simulate --list-scenarios

# v3.0: Deterministically replay a recorded trajectory and verify 100% parity
node src/cli.js trajectory-replay --in artifacts/ui-drift-resilience.trajectory.json --strict

# v3.0: Verify constraint & drift budget scorecard (strict | balanced | permissive | custom.yaml)
node src/cli.js verify-budget --in artifacts/ui-drift-resilience.trajectory.json --budget balanced

# v3.0: Export standalone zero-CDN HTML trajectory viewer (supports --lang zh|en)
node src/cli.js viewer --in artifacts/ui-drift-resilience.trajectory.json --out artifacts/trajectory-viewer.html

# v3.1: Run 3×3 scenario × policy preset evaluation matrix + export JSON & HTML scorecard
node src/cli.js matrix --seed 42 --out artifacts/matrix-scorecard.json --html artifacts/matrix-scorecard.html
node src/cli.js matrix --seed 42 --scenarios happy-release --presets strict --strict

# v3.2: Diff two matrix scorecards for regressions (Markdown / JSON / CI gate)
node src/cli.js matrix-diff baseline.json candidate.json --format markdown --out diff.md --fail-on-regression

# v3.2: Compile skill or trajectory into a safe dry-run POSIX adb shell script
node src/cli.js compile-adb --skill skills/send-status-note.skill.json --serial emulator-5554 --out artifacts/send-status-note.dryrun.adb.sh
node src/cli.js compile-adb --trajectory artifacts/ui-drift-resilience.trajectory.json --json

# Start the web control console and MCP JSON-RPC 2.0 endpoint
node src/cli.js serve --port 4173 --host 127.0.0.1
```

## Architecture

```
droid-body/
├── src/
│   ├── core/
│   │   ├── ui_tree.js         # uiautomator XML parser, bounds/center math, hitTest, serializer
│   │   ├── skill_compiler.js  # Trace compiler, multi-strategy selector chains, replay engine
│   │   ├── healer.js          # Weighted semantic/structural self-healer + optional VLM hook
│   │   ├── hitl_gate.js         # 5-category HITL policy gate + SHA-256 hash-chained audit ledger
│   │   ├── policy.js            # Declarative JSON/YAML action policy engine (v2.0)
│   │   ├── trajectory.js        # SHA-256 chained trajectory recorder, integrity verifier, diff & replayer (v3.0)
│   │   ├── budget_verifier.js   # Constraint & drift budget verifier with presets & YAML loader (v3.0)
│   │   ├── world_sim.js         # Seedable closed-loop mock Android world simulator (v3.0)
│   │   ├── trajectory_viewer.js # Zero-CDN interactive HTML trajectory viewer with scrubber (v3.0)
│   │   ├── matrix_runner.js     # Multi-scenario × multi-preset deterministic 3×3 matrix runner (v3.1)
│   │   ├── matrix_viewer.js     # Zero-CDN interactive HTML matrix scorecard & SVG bar chart (v3.1)
│   │   ├── matrix_diff.js       # Cell-by-cell matrix regression diff engine & Markdown reporter (v3.2)
│   │   ├── adb_compiler.js      # Safe dry-run POSIX adb shell script compiler with HITL checkpoints (v3.2)
│   │   ├── device.js            # Mock Android emulator (4 screens, UI v1/v2 drift) + opt-in adb builder
│   │   ├── mcp.js               # MCP JSON-RPC 2.0 tool manifest & dispatcher (14 tools)
│   │   └── runtime.js           # Shared stateful runtime factory
│   ├── server.js                # Zero-dep node:http REST + MCP + static server
│   └── cli.js                   # compile | replay | heal | audit | simulate | trajectory-replay | verify-budget | viewer | matrix | matrix-diff | compile-adb | serve
├── public/                      # Supabase-inspired dark emerald engineering console (0 CDNs)
├── skills/                      # Sample compiled deterministic .skill.json workflow
├── test/                        # 76 node:test unit, policy, hardening, sim, trajectory, budget, viewer, matrix, diff, adb & HTTP tests
├── scripts/
│   ├── bench.mjs                # Lightweight throughput benchmark for core modules
│   └── record_replay_demo.mjs   # End-to-end v2.0 policy + drift demo
├── artifacts/                   # Trajectory JSON, 3×3 Matrix JSON/HTML, viewer & 1440x900 Playwright screenshots
└── DESIGN.md                    # Supabase design system reference tokens
```

## Selector Fallback Order

Every compiled step emits an ordered selector chain evaluated deterministically:

1. `resource-id` — exact Android resource identifier match
2. `content-desc` — exact accessibility content description match
3. `exact-text` — exact visible text match (prefers clickable / matching class)
4. `fuzzy-neighbor` — widget class + region + neighbor sibling context match
5. **Self-Heal Fallback** — weighted similarity scorer (`semantic 36%`, `resource-id 22%`, `classRole 14%`, `interaction 10%`, `spatial 10%`, `neighbors 8%`) with optional VLM/LLM endpoint hook and diff proof

## Opt-In `adb` Adapter

`buildAdbCommand()` in `src/core/device.js` is **read-only by default** (`devices`, `dumpUiXml`, `screenshot`). Mutating commands (`tap`, `inputText`, `swipe`, `keyevent`, `launch`) throw unless `{ allowWrite: true }` is explicitly supplied, and all serials, coordinates, components, and text inputs are sanitized against shell injection.

## MCP JSON-RPC 2.0 Tools

Exposed at `GET /api/mcp/manifest` and `POST /api/mcp`:

- `droid_dump_ui_tree`
- `droid_tap`
- `droid_navigate`
- `droid_replay_skill`
- `droid_heal_selector`
- `droid_hitl_decide`
- `droid_audit_verify`
- `droid_adb_preview`
- `droid_run_simulation` *(v3.0)*
- `droid_verify_budget` *(v3.0)*
- `droid_export_trajectory_viewer` *(v3.0)*
- `droid_run_matrix` *(v3.1)*
- `droid_diff_matrix` *(v3.2)*
- `droid_compile_adb_script` *(v3.2)*

## v3.2 Dry-Run ADB Script Compiler & Matrix Regression Diff Gate

- **Safe Dry-Run ADB Shell Script Compiler (`src/core/adb_compiler.js`)**: Compiles any `.skill.json` or `.trajectory.json` into a strictly POSIX single-quoted `sh` script (`droid-body.adb-script/v3.2`) with `DRY_RUN=1` + `ALLOW_WRITE=0` defaults, preflight assertions (`adb` binary, device online, exact serial match, `wm size`, `uiautomator dump`), interactive HITL checkpoints (`confirm_hitl` failing closed on non-interactive runs) for high-risk actions, skipped simulation/denied-policy markers, and per-risk-category rollback notes. Never executes `adb`.
- **Matrix Regression Diff Engine (`src/core/matrix_diff.js`)**: Diffs baseline vs candidate `droid-body.matrix/v3.1` scorecards cell-by-cell (`PASS -> FAIL`, score drop with optional `--max-score-drop`, SHA-256 integrity loss, audit chain regression, determinism/parity drops, selector failure increases, added/removed cells), emits GFM Markdown (`--format markdown`) or JSON, and exits `1` under `--fail-on-regression` for CI PR gates.
- **CLI / HTTP / MCP v3.2**: `node src/cli.js compile-adb`, `node src/cli.js matrix-diff`, `POST /api/adb/compile`, `POST /api/matrix/diff`, and MCP tools `droid_compile_adb_script` & `droid_diff_matrix`.

## v3.1 Multi-Scenario × Multi-Preset Matrix Scorecard

- **Matrix Runner (`src/core/matrix_runner.js`)**: Runs all `3` closed-loop scenarios (`happy-release`, `ui-drift-resilience`, `policy-stress-test`) × `3` paired policy/budget presets (`strict`, `balanced`, `permissive`) = **`9` deterministic evaluations** with SHA-256 `matrixHash`, replay parity verification (**100% parity across 9/9 cells**), and row/column averages (`8/9 PASS`, `88.9%`, avg `94.3/100`; `policy-stress-test × strict` fails intentionally on blocked `com.droidbody.settings`).
- **Zero-CDN Interactive Matrix Scorecard (`src/core/matrix_viewer.js`)**: Single-file offline HTML with strict CSP (`default-src 'none'`), `中 / EN` toggle, clickable 3×3 heatmap grid, inline SVG grouped bar chart, sorted Cell Detail Inspector (violations/warnings pinned first), filterable 9-run ledger, and safe cross-links to the Trajectory Viewer & JSON downloads.
- **CLI / HTTP / MCP v3.1**: `node src/cli.js matrix`, `GET /api/matrix`, `POST /api/matrix/run`, `GET /api/matrix/viewer`, and MCP tool `droid_run_matrix`.

## v3.0 World Simulator, Trajectory Verifier & Zero-CDN HTML Viewer

- **Closed-Loop Mock Android World Simulator (`src/core/world_sim.js`)**: Seedable Mulberry32 PRNG + virtual monotonic clock executing 3 reproducible scenarios:
  - `happy-release` — Launcher → Notes save → Messages compose → HITL-gated outbound send on UI v1
  - `ui-drift-resilience` — Mid-run UI `v1 → v2` mutation exercising self-healing (`2` healed steps, `min 88%` confidence, `100%` deterministic replay parity)
  - `policy-stress-test` — Package blacklist denial, sliding-window rate limit, deferred HITL approval, and safe `HITL_SKIPPED_DRIFT` skip
- **Deterministic Trajectory Recorder & Replayer (`src/core/trajectory.js`)**: Schema `droid-body.trajectory/v3` with per-step SHA-256 hash chain (`prevStepHash -> stepHash`), canonical root `trajectoryHash`, atomic JSON save/load, structural `diffTrajectories()`, and strict replay parity reporting.
- **Constraint & Drift Budget Verifier (`src/core/budget_verifier.js`)**: 14-check scorecard with `strict` / `balanced` / `permissive` presets or custom JSON/YAML budget files covering trajectory integrity, audit chain, step/drift/heal budgets, `minHealConfidence`, `maxLoopRepeats`, HITL enforcement, `allowedScreens`, and `forbiddenPackages`.
- **Zero-CDN Interactive HTML Trajectory Viewer (`src/core/trajectory_viewer.js`)**: Single-file offline report styled in the Supabase dark emerald palette with strict CSP (`default-src 'none'`), full XSS escaping, `中 / EN` toggle, playback scrubber (`0.5x` / `1x` / `2x`, keyboard arrows & `Space`), color-coded risk/drift timeline track, live SVG Android viewport replay highlighting targeted nodes, self-healing diff proof, and budget scorecard.
- **REST API v3.0**: `GET /api/sim/scenarios`, `POST /api/sim/run`, `GET /api/trajectory`, `POST /api/trajectory/replay`, `POST /api/trajectory/verify`, `GET /api/trajectory/viewer`.

## v2.0 Declarative Action Policy Engine & Closed-Loop Demo

- **`src/core/policy.js`**: Zero-dependency JSON / YAML subset policy engine enforcing:
  - `blockedPackages` (exact match or wildcard prefix like `com.bank.*`)
  - `forceHitlCategories` & `forceHitlPatterns` (mandatory human approval)
  - `maxActionsPerMinute` (sliding 60s window rate limit for mutating actions)
  - `allowedHours` (`{ enabled, startHour, endHour, tzOffsetMinutes }`, supports overnight windows)
- Exposed at `GET /api/policy` and `POST /api/policy`; default policy preserves full backwards compatibility.
- Run the end-to-end v2.0 loop (record → compile → policy deny → rate limit → UI `v1→v2` drift skip → SHA-256 audit chain verify):

```bash
node scripts/record_replay_demo.mjs
```

## Hardening & Benchmark

- **Drift-safe HITL execution**: Queued approvals pin `expectedResourceId`; if the app mutates (`v1 -> v2`) before approval, execution is skipped and logged as `HITL_SKIPPED_DRIFT` rather than tapping a shifted node.
- **Bounded VLM fallback**: `proposeHeal()` aborts slow VLM endpoints via `AbortController` (`timeoutMs`, default `5000ms`) and falls back cleanly to the offline deterministic heuristic.
- **Parser, ADB & HTTP safety**: Guards `decodeXmlEntities()` against invalid Unicode code points (`> 0x10FFFF`), rejects flag-like ADB serials and newline/empty `inputText`, enforces stricter `pkg/.Activity` launch format, fixes static prefix traversal with `path.sep` check, adds `HEAD` + `nosniff` + `413` handling, and supports `--flag=value` CLI parsing with atomic `compile --out` writes.
- **Throughput (`node scripts/bench.mjs`)**: ~`23k` XML parses/s, ~`1.17M` selector resolves/s, `0.82 ms` avg self-heal, `2.91 ms` for 300-entry SHA-256 audit chain record+verify.

## License

MIT — see [LICENSE](./LICENSE).
