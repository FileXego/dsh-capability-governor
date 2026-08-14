# dsh-capability-governor — MVP 0.1

A human-model shared capability governor for DeepSeek Harness (DSH).

> **Describe capability. Govern availability. Hide implementation.**

This MVP deliberately manages **trusted, already-defined Dynamic Cordis plugins** only. It does not search npm, install unknown code, or replace DSH's plugin runtime.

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
- Derives a small `risk` (`read` / `local-write` / `external-write`) and `tags`
  per capability from structural metadata.
- Serializes same-capability lifecycle operations without a global mutex.
- Uses DSH's official `dynamicCordisRunner` for run/stop lifecycle.
- Keeps the default mode at `ask`.
- Does **not** add an extra LLM call.

## Policy semantics

| Mode | Human meaning | Model behavior |
|---|---|---|
| `off` | Disabled | Cannot activate |
| `ask` | Human gate | Can request; receives approval-required |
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
Model tools ──▶│ Governor │
              └────┬─────┘
                   │
            policy + reconcile
                   │
                   ▼
         DynamicCordisRuntime
                   │
                   ▼
        DSH dynamicCordisRunner
```

There is one source of truth for decisions: the Governor. The runtime remains DSH's source of truth for actual plugin execution state.

## Complexity

- Policy lookup: average `O(1)` (`WeakMap` + `Map`).
- Request/release policy decision: `O(1)` excluding DSH runtime work.
- Capability listing/filtering: `O(N)` because enumeration must visit matching session plugins.
- Extra model inference calls: `0`.
- Extra vector/database infrastructure: `0`.

## MVP boundary

This release intentionally does **not** yet provide:

- profile-installed plugin enable/disable projection;
- lease/TTL/turn scopes;
- semantic embedding search;
- automatic provider ranking;
- automatic npm/Git installation;
- custom React management UI.

Those can be added behind the same `CapabilityGovernorService` contract without changing the model-facing three-tool interface.

> Note: persisted mode is keyed by capability id. Dynamic Cordis plugin ids are
> minted per session, so their intent does not meaningfully outlive a restart;
> the persistence mechanism is what matters and applies unchanged once a
> capability has a stable id (e.g. a profile-installed provider).

## Integration test

`test/integration.mjs` boots a real DSH profile (dsh-base +
dsh-cordis-host-runner + this governor), creates an Agent, defines a host-only
demo dynamic plugin, and drives `setMode(auto)` → `request` → real
`dynamicCordisRunner.run` → tool appears → `release` → real `stop` → tool
disappears. It is not part of `npm test`; see the file header for how to run it.

## Safety model

`auto` only permits lifecycle control over code already known to the DSH Dynamic Cordis registry. Installation of new/untrusted code is outside the MVP and should remain a separate human trust boundary.

## Developer-preview note

DeepSeek Harness is still a developer preview. This package targets the current public `0.1.0-rc.x` service seams and uses broad peer ranges within the `0.1.x` preview line. Breaking upstream changes may require a small adapter update.
