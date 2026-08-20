# dsh-capability-governor — MVP 0.1

A human-model shared capability governor for DeepSeek Harness (DSH).

> **Describe capability. Govern availability. Hide implementation.**

The governor manages two trusted provider kinds — **Dynamic Cordis plugins** and
**profile-installed plugins** — and never searches npm, installs unknown code,
or replaces DSH's plugin runtime. Profile plugins opt in by declaring
`config.capabilities`, which also gives their capabilities stable ids that
survive a restart.

## What it does

- Exposes one authoritative `ctx.capabilityGovernor` service.
- Gives the model exactly three generic tools:
  - `capability_list`
  - `capability_request`
  - `capability_release`
- Gives the human one direct command:
  - `/capability [id] [off|ask|auto|on]`
- Separates durable *intent* (policy mode) from observed runtime state.
- Persists human intent through DSH's official `ctx.settings` seam (degrades to
  in-memory when no settings service is mounted).
- Discovers capabilities from two providers: `dynamicCordisRunner` (on-demand)
  and the Loader (profile-installed, stable ids).
- Reads explicit `capabilities: [...]` metadata first (Discovery level 1) and
  falls back to structural inference for `risk` / `tags`.
- Turns `ask` mode into a real one-shot approval via DSH's `ctx.approval`.
- Serializes same-capability lifecycle operations without a global mutex.
- Keeps the default mode at `ask`.
- Does **not** add an extra LLM call.

## Policy semantics

| Mode | Human meaning | Model behavior |
|---|---|---|
| `off` | Disabled | Cannot activate |
| `ask` | Human gate | Can request; a real one-shot `ctx.approval` prompt decides (falls back to `approval-required` with no answerer) |
| `auto` | Model-managed | May activate and release |
| `on` | Pinned on | Activated immediately; model cannot release |

Human policy dominates model requests.

## Runtime state

The governor reports a separate runtime state:

- `inactive`
- `starting`
- `active`
- `stopping`
- `failed`

For example, `mode=auto` with `state=inactive` is normal: the model is *allowed* to activate the capability, but it is not currently running.

## Capability discovery

Discovery is layered, explicit metadata first:

1. **Explicit metadata** — a profile plugin declares `config.capabilities` in its
   composition row; each declared id is stable and survives a restart:

   ```yaml
   - id: github
     name: '@your-org/dsh-github'
     config:
       capabilities:
         - id: github.pull_request.read
           description: Read GitHub pull requests
           risk: read
         - id: github.pull_request.write
           description: Modify GitHub pull requests
           risk: external-write
   ```

2. **Structural inference** — otherwise the governor derives a single capability
   per provider and infers `risk` (`read` / `local-write` / `external-write`)
   and `tags` from the id/title/purpose.

A profile plugin that declares no capabilities is not governed (it stays
invisible to the model), so only opt-in plugins enter the capability surface.

## Requirements

- Node.js 22.19+ (or a DSH-supported newer Node version)
- A current DeepSeek Harness developer-preview install/profile
- `@deepseek-ai/dsh-cordis-host-runner` present in the selected DSH composition
- pnpm/npm for building this local package

## Build

```bash
npm install
npm run build
npm test
```

## Install into a DSH profile

Build first, then add the local package as a DSH plugin bundle:

```bash
dsh plugin --profile web add /absolute/path/to/dsh-capability-governor
```

Inspect the composed config:

```bash
dsh --profile web --dump-config
```

Then start DSH as usual, for example:

```bash
dsh web
```

If your profile is not named `web`, replace it with your actual profile name.

## Human usage

List all capabilities:

```text
/capability
```

Inspect one:

```text
/capability my-plugin-id
```

Allow the model to manage one dynamically:

```text
/capability my-plugin-id auto
```

Pin one on:

```text
/capability my-plugin-id on
```

Disable one:

```text
/capability my-plugin-id off
```

Return to human approval mode:

```text
/capability my-plugin-id ask
```

## Model behavior

The model sees only generic capability governance tools, not plugin-specific governor tools.

Typical flow:

1. `capability_list({ query: "github" })`
2. `capability_request({ id: "..." })`
3. Use the newly active plugin's tools on the next agent step.
4. `capability_release({ id: "..." })` when no longer needed.

No plugin-specific UI or activation adapter is required by the governor.

## Architecture

```text
                 Human
                   │
             /capability
                   │
                   ▼
              ┌──────────┐
Model tools ──▶│ Governor │◀── ctx.approval (ask mode)
              └────┬─────┘
                   │
            policy + reconcile
                   │
        ┌──────────┴──────────┐
        ▼                     ▼
DynamicCordisRuntime    ProfileRuntime
        │                     │
        ▼                     ▼
DSH dynamicCordisRunner  DSH Loader (config.capabilities)
```

There is one source of truth for decisions: the Governor. Each runtime remains DSH's source of truth for actual plugin execution state.

## Complexity

- Policy lookup: average `O(1)` (`Map`); per-capability serialization via `WeakMap` + `Map` locks.
- Request/release policy decision: `O(1)` excluding DSH runtime work.
- Capability listing/filtering: `O(N)` because enumeration must visit matching session plugins.
- Extra model inference calls: `0`.
- Extra vector/database infrastructure: `0`.

## MVP boundary

This release intentionally does **not** yet provide:

- runtime enable/disable of profile providers (profile release is intent-only);
- lease/TTL/turn scopes;
- semantic embedding search;
- automatic provider ranking;
- automatic npm/Git installation;
- custom React management UI.

Those can be added behind the same `CapabilityGovernorService` contract without changing the model-facing three-tool interface.

## Integration test

`test/integration.mjs` boots a real DSH profile (dsh-base +
dsh-cordis-host-runner + this governor + a demo profile provider), creates an
Agent, then drives the full loop: a host-only demo dynamic plugin
(`setMode(auto)` → `request` → real `dynamicCordisRunner.run` → tool appears →
`release` → real `stop` → tool disappears), and a profile capability with a
stable id (`list` → `request` granted already-active → `release` no-op). It is
not part of `npm test`; see the file header for how to run it.

## Safety model

`auto` only permits lifecycle control over already-trusted providers: code already defined in the DSH Dynamic Cordis registry, or plugins already installed in the profile. Installation of new/untrusted code is outside the governor and should remain a separate human trust boundary.

## Developer-preview note

DeepSeek Harness is still a developer preview. This package targets the current public `0.1.0-rc.x` service seams and uses broad peer ranges within the `0.1.x` preview line. Breaking upstream changes may require a small adapter update.
