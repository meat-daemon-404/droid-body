# droid-body

Zero-dependency, local-first **Decoupled Android / Emulator Body Runtime** for local coding agents.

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
│   │   ├── hitl_gate.js       # 5-category HITL policy gate + SHA-256 hash-chained audit ledger
│   │   ├── device.js          # Mock Android emulator (4 screens, UI v1/v2 drift) + opt-in adb builder
│   │   ├── mcp.js             # MCP JSON-RPC 2.0 tool manifest & dispatcher
│   │   └── runtime.js         # Shared stateful runtime factory
│   ├── server.js              # Zero-dep node:http REST + MCP + static server
│   └── cli.js                 # compile | replay | heal | audit | serve
├── public/                    # Supabase-inspired dark emerald engineering console (0 CDNs)
├── skills/                    # Sample compiled deterministic .skill.json workflow
├── test/                      # 26 node:test unit, policy, hardening & HTTP integration tests
├── scripts/
│   └── bench.mjs              # Lightweight throughput benchmark for core modules
├── artifacts/                 # 1440x900 Playwright visual QA screenshots
└── DESIGN.md                  # Supabase design system reference tokens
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
