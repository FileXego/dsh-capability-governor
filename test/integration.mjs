// Real DSH integration loop for dsh-capability-governor.
//
// This is NOT part of `npm test` (it needs a live DSH profile). It boots a
// profile that composes dsh-base + dsh-cordis-host-runner + this governor,
// creates a real Agent, defines a host-only dynamic plugin, then drives the
// governor through the full loop:
//
//   setMode(auto) -> request -> real dynamicCordisRunner.run -> tool appears
//   -> release -> real stop -> tool disappears
//
// Run it from inside a DSH profile directory (so `@deepseek-ai/*` resolves via
// the harness home's flat module fallback), e.g. after installing this package
// as a bundle:
//
//   node test/integration.mjs
//
// It prints one PASS/FAIL line per assertion and exits 0 only when all pass.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { boot, loadOptionalPatches, loadProfile } from '@deepseek-ai/dsh-app-boot'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'

const INSTALL_ANCHOR = process.env.DSH_INSTALL_ANCHOR
const HOME = process.env.DSH_HOME
const PROFILE_DIR = process.env.DSH_PROFILE_DIR

if (!INSTALL_ANCHOR || !HOME || !PROFILE_DIR) {
  throw new Error('set DSH_INSTALL_ANCHOR, DSH_HOME, and DSH_PROFILE_DIR before running')
}

const DEMO_HOST = `
return {
  inject: ['tools'],
  apply(ctx) {
    harness.registerTool(ctx, harness.defineTool({
      name: 'governor_demo_echo',
      description: 'Echo the given text back (governor integration fixture).',
      parameters: { text: { type: 'string', required: true } },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: String(value) }],
      },
      async execute(args) { return args.text },
    }))
  },
}
`

const results = []
async function check(label, fn) {
  try {
    await fn()
    results.push(`PASS  ${label}`)
  } catch (error) {
    results.push(`FAIL  ${label}: ${error.message}`)
  }
}

const profile = loadProfile('dsh', 'govtest', INSTALL_ANCHOR, HOME)
const bundlePatches = profile.layers.flatMap((layer) => layer.patches)
const homePatches = loadOptionalPatches('dsh', `${HOME}/cordis.patch.yml`) ?? []
const allPatches = [...bundlePatches, ...profile.patches, ...homePatches]

const ctx = await boot('dsh', `${PROFILE_DIR}/cordis.yml`, allPatches)

await check('governor service is registered', () => {
  assert.ok(ctx.get('capabilityGovernor'), 'capabilityGovernor missing')
})

await check('model tools are registered', () => {
  for (const name of ['capability_list', 'capability_request', 'capability_release']) {
    assert.ok(ctx.tools.get(name), `tool ${name} missing`)
  }
})

const defaultModel = ctx.get('agentDefaultModel')
const selection = defaultModel.currentSelection()
const { agent } = await ctx.agents.create({
  sessionId: SessionId(`session-${randomUUID()}`),
  meta: { cwd: process.cwd() },
  agentOptions: { provider: selection.provider, model: selection.model },
  setup: (agentCtx) => { installModelSelection(agentCtx, { current: selection, assembled: undefined }) },
})

await check('human /capability command is registered', () => {
  assert.ok(ctx.commands.list(agent).some((d) => d.name === 'capability'), '/capability missing')
})

const receipt = ctx.dynamicCordisRunner.define({
  sessionId: agent.session.id,
  plugin: { kind: 'new', idPrefix: 'demo' },
  name: 'Governor Demo Echo',
  purpose: 'Echo a string back for governor integration testing.',
  code: { host: DEMO_HOST },
})
const pluginId = String(receipt.pluginId)

await check('capability_list exposes the demo capability', async () => {
  const items = await ctx.capabilityGovernor.list(agent)
  assert.ok(items.some((d) => d.id === pluginId), `demo capability ${pluginId} not listed`)
})

await check('demo tool absent before activation', () => {
  assert.equal(ctx.tools.get('governor_demo_echo'), undefined)
})

await check('setMode(auto) leaves runtime inactive', async () => {
  const view = await ctx.capabilityGovernor.setMode(agent, pluginId, 'auto')
  assert.equal(view.mode, 'auto')
  assert.equal(view.state, 'inactive')
})

await check('request activates the plugin and registers its tool', async () => {
  const decision = await ctx.capabilityGovernor.request(agent, pluginId)
  assert.equal(decision.status, 'granted', JSON.stringify(decision))
  assert.ok(ctx.tools.get('governor_demo_echo'), 'demo tool did not appear')
})

await check('release deactivates and unregisters its tool', async () => {
  const decision = await ctx.capabilityGovernor.release(agent, pluginId)
  assert.equal(decision.status, 'released', JSON.stringify(decision))
  assert.equal(ctx.tools.get('governor_demo_echo'), undefined)
})

// ── profile-installed capability: stable id + explicit metadata ─────────────
await check('approval service is mounted for ask-mode', () => {
  assert.ok(ctx.get('approval'), 'approval service missing')
})

await check('capability_list exposes the profile capability with a stable id', async () => {
  const items = await ctx.capabilityGovernor.list(agent)
  const profile = items.find((d) => d.id === 'demo.profile.echo')
  assert.ok(profile, 'demo.profile.echo not listed')
  assert.equal(profile.kind, 'profile')
  assert.equal(profile.pluginId, 'demo-profile')
  assert.equal(profile.risk, 'read')
})

await check('profile request grants already-active without starting anything', async () => {
  await ctx.capabilityGovernor.setMode(agent, 'demo.profile.echo', 'auto')
  const decision = await ctx.capabilityGovernor.request(agent, 'demo.profile.echo')
  assert.equal(decision.status, 'granted', JSON.stringify(decision))
  assert.equal(decision.runtimeStatus, 'already-active')
})

await check('profile release is an intent-only no-op', async () => {
  const decision = await ctx.capabilityGovernor.release(agent, 'demo.profile.echo')
  assert.equal(decision.status, 'released', JSON.stringify(decision))
})

console.log(results.join('\n'))
const failed = results.filter((r) => r.startsWith('FAIL'))
console.log(failed.length === 0 ? '\nINTEGRATION OK' : `\nINTEGRATION FAILED (${failed.length})`)
process.exit(failed.length === 0 ? 0 : 1)
