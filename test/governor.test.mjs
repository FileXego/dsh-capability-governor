import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { CapabilityGovernorService } from '../lib/governor.js'

function descriptor(id, overrides = {}) {
  return {
    id,
    pluginId: id,
    kind: 'dynamic-cordis',
    title: id,
    description: `${id} capability`,
    risk: 'read',
    tags: [id],
    ...overrides,
  }
}

class FakeRuntime {
  constructor(descriptors) {
    this.descriptors = new Map(descriptors.map((d) => [d.id, d]))
    this.active = new Set()
    this.failActivate = new Set()
    this.failDeactivate = new Set()
    this.activateLog = []
    this.deactivateLog = []
  }

  async list() { return [...this.descriptors.values()] }
  async get(_agent, id) { return this.descriptors.get(id) }
  async state(_agent, id) { return this.active.has(id) ? 'active' : 'inactive' }

  async activate(_agent, id) {
    this.activateLog.push(id)
    if (this.failActivate.has(id)) throw new Error('boom')
    if (this.active.has(id)) return { status: 'already-active' }
    this.active.add(id)
    return { status: 'running' }
  }

  async deactivate(_agent, id) {
    this.deactivateLog.push(id)
    if (this.failDeactivate.has(id)) throw new Error('boom')
    this.active.delete(id)
    return { ok: true }
  }
}

const AGENT = { session: { id: 'agent-1' } }

function governor(descriptors, ctx) {
  const runtime = new FakeRuntime(descriptors)
  const gov = new CapabilityGovernorService(ctx ?? new Context(), { dynamicRuntime: runtime })
  return { gov, runtime }
}

function withApproval(outcome) {
  const ctx = new Context()
  ctx.provide('approval', { request: async () => outcome })
  return ctx
}

test('off: model request is denied and cannot activate', async () => {
  const { gov, runtime } = governor([descriptor('github')])
  await gov.setMode(AGENT, 'github', 'off')
  const decision = await gov.request(AGENT, 'github')
  assert.equal(decision.status, 'denied')
  assert.equal(decision.reason, 'human-policy-off')
  assert.equal(runtime.active.has('github'), false)
})

test('ask without approval service returns approval-required', async () => {
  const { gov, runtime } = governor([descriptor('github')])
  const decision = await gov.request(AGENT, 'github')
  assert.equal(decision.status, 'approval-required')
  assert.equal(runtime.active.has('github'), false)
})

test('ask with allowed-once approval activates', async () => {
  const runtime = new FakeRuntime([descriptor('github')])
  const gov = new CapabilityGovernorService(withApproval('allowed-once'), { dynamicRuntime: runtime })
  const decision = await gov.request(AGENT, 'github')
  assert.equal(decision.status, 'granted')
  assert.equal(runtime.active.has('github'), true)
})

test('ask with rejected approval denies', async () => {
  const runtime = new FakeRuntime([descriptor('github')])
  const gov = new CapabilityGovernorService(withApproval('rejected'), { dynamicRuntime: runtime })
  const decision = await gov.request(AGENT, 'github')
  assert.equal(decision.status, 'denied')
  assert.equal(decision.reason, 'approval-rejected')
  assert.equal(runtime.active.has('github'), false)
})

test('ask with unavailable approval falls back to approval-required', async () => {
  const runtime = new FakeRuntime([descriptor('github')])
  const gov = new CapabilityGovernorService(withApproval('unavailable'), { dynamicRuntime: runtime })
  const decision = await gov.request(AGENT, 'github')
  assert.equal(decision.status, 'approval-required')
})

test('auto: request activates then release deactivates', async () => {
  const { gov, runtime } = governor([descriptor('github')])
  await gov.setMode(AGENT, 'github', 'auto')

  const request = await gov.request(AGENT, 'github')
  assert.equal(request.status, 'granted')
  assert.equal(request.runtimeStatus, 'running')
  assert.equal(runtime.active.has('github'), true)

  const release = await gov.release(AGENT, 'github')
  assert.equal(release.status, 'released')
  assert.equal(runtime.active.has('github'), false)
})

test('on: pinned active immediately and model release is retained', async () => {
  const { gov, runtime } = governor([descriptor('github')])
  await gov.setMode(AGENT, 'github', 'on')
  assert.equal(runtime.active.has('github'), true)

  const release = await gov.release(AGENT, 'github')
  assert.equal(release.status, 'retained')
  assert.equal(release.reason, 'human-pinned-on')
  assert.equal(runtime.active.has('github'), true)
})

test('setMode off while active deactivates', async () => {
  const { gov, runtime } = governor([descriptor('github')])
  await gov.setMode(AGENT, 'github', 'on')
  assert.equal(runtime.active.has('github'), true)

  const view = await gov.setMode(AGENT, 'github', 'off')
  assert.equal(view.mode, 'off')
  assert.equal(view.state, 'inactive')
  assert.equal(runtime.active.has('github'), false)
})

test('setMode on while inactive activates', async () => {
  const { gov, runtime } = governor([descriptor('github')])
  const view = await gov.setMode(AGENT, 'github', 'on')
  assert.equal(view.mode, 'on')
  assert.equal(view.state, 'active')
  assert.equal(runtime.active.has('github'), true)
})

test('idempotency: request of active capability returns already-active', async () => {
  const { gov } = governor([descriptor('github')])
  await gov.setMode(AGENT, 'github', 'auto')
  await gov.request(AGENT, 'github')
  const second = await gov.request(AGENT, 'github')
  assert.equal(second.status, 'granted')
  assert.equal(second.runtimeStatus, 'already-active')
})

test('idempotency: release of inactive capability succeeds', async () => {
  const { gov } = governor([descriptor('github')])
  await gov.setMode(AGENT, 'github', 'auto')
  const release = await gov.release(AGENT, 'github')
  assert.equal(release.status, 'released')
})

test('failure: runtime activate throw becomes structured activation-failed', async () => {
  const { gov, runtime } = governor([descriptor('github')])
  runtime.failActivate.add('github')
  await gov.setMode(AGENT, 'github', 'auto')
  const decision = await gov.request(AGENT, 'github')
  assert.equal(decision.status, 'failed')
  assert.equal(decision.reason, 'activation-failed')
})

test('unknown capability becomes unavailable', async () => {
  const { gov } = governor([descriptor('github')])
  const decision = await gov.request(AGENT, 'nope')
  assert.equal(decision.status, 'unavailable')
})

test('list returns mode/state/risk/tags', async () => {
  const { gov } = governor([descriptor('github')])
  await gov.setMode(AGENT, 'github', 'auto')
  const items = await gov.list(AGENT)
  assert.equal(items.length, 1)
  assert.equal(items[0].mode, 'auto')
  assert.equal(items[0].state, 'inactive')
  assert.equal(items[0].risk, 'read')
  assert.equal(items[0].kind, 'dynamic-cordis')
  assert.deepEqual(items[0].tags, ['github'])
})

test('list merges dynamic and profile capabilities by stable id', async () => {
  const dynamic = new FakeRuntime([descriptor('dyn')])
  const profile = new FakeRuntime([{
    id: 'web.search',
    pluginId: 'tool-web',
    kind: 'profile',
    title: 'Web search',
    description: 'Search the web',
    risk: 'read',
    tags: ['web', 'search'],
  }])
  const gov = new CapabilityGovernorService(new Context(), { dynamicRuntime: dynamic, profileRuntime: profile })

  const items = await gov.list(AGENT)
  assert.deepEqual(items.map((i) => i.id).sort(), ['dyn', 'web.search'])
  const web = items.find((i) => i.id === 'web.search')
  assert.equal(web.kind, 'profile')
  assert.equal(web.pluginId, 'tool-web')
})

test('concurrency: same-capability operations serialize', async () => {
  const runtime = new SlowRuntime([descriptor('github')])
  const gov = new CapabilityGovernorService(new Context(), { dynamicRuntime: runtime })
  await gov.setMode(AGENT, 'github', 'auto')

  const [first, second] = await Promise.all([
    gov.request(AGENT, 'github'),
    gov.request(AGENT, 'github'),
  ])

  assert.equal(first.runtimeStatus, 'running')
  assert.equal(second.runtimeStatus, 'already-active')
  assert.equal(runtime.active.has('github'), true)
})

class SlowRuntime extends FakeRuntime {
  async activate(agent, id) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    return super.activate(agent, id)
  }
}

class AwaitingApprovalRuntime extends FakeRuntime {
  async activate() {
    return { status: 'awaiting-approval', message: 'pending host approval' }
  }
}

test('auto: awaiting-approval runtime grants with message', async () => {
  const runtime = new AwaitingApprovalRuntime([descriptor('github')])
  const gov = new CapabilityGovernorService(new Context(), { dynamicRuntime: runtime })
  await gov.setMode(AGENT, 'github', 'auto')
  const decision = await gov.request(AGENT, 'github')
  assert.equal(decision.status, 'granted')
  assert.equal(decision.runtimeStatus, 'awaiting-approval')
  assert.equal(decision.message, 'pending host approval')
})

test('ask with cancelled approval denies with approval-cancelled', async () => {
  const runtime = new FakeRuntime([descriptor('github')])
  const gov = new CapabilityGovernorService(withApproval('cancelled'), { dynamicRuntime: runtime })
  const decision = await gov.request(AGENT, 'github')
  assert.equal(decision.status, 'denied')
  assert.equal(decision.reason, 'approval-cancelled')
  assert.equal(runtime.active.has('github'), false)
})

test('failure: runtime deactivate throw becomes structured runtime-failed', async () => {
  const { gov, runtime } = governor([descriptor('github')])
  runtime.failDeactivate.add('github')
  await gov.setMode(AGENT, 'github', 'auto')
  await gov.request(AGENT, 'github')
  const decision = await gov.release(AGENT, 'github')
  assert.equal(decision.status, 'failed')
  assert.equal(decision.reason, 'runtime-failed')
  assert.equal(runtime.active.has('github'), true)
})

test('setMode off with rejecting persist still reconciles runtime', async () => {
  let persistCalls = 0
  const ctx = new Context()
  ctx.provide('settings', {
    register() {
      return {
        get: () => ({}),
        update: async () => {
          persistCalls += 1
          throw new Error('persist boom')
        },
      }
    },
  })
  const runtime = new FakeRuntime([descriptor('github')])
  const gov = new CapabilityGovernorService(ctx, { dynamicRuntime: runtime })
  await gov.setMode(AGENT, 'github', 'on')
  assert.ok(persistCalls > 0, 'persist was attached and attempted')

  const view = await gov.setMode(AGENT, 'github', 'off')
  assert.equal(view.mode, 'off')
  assert.equal(view.state, 'inactive')
  assert.equal(runtime.deactivateLog.includes('github'), true)
  assert.equal(runtime.active.has('github'), false)
})

test('id collision: list and get agree on first provider kind', async () => {
  const dynamic = new FakeRuntime([descriptor('dup')])
  const profile = new FakeRuntime([{ ...descriptor('dup'), kind: 'profile' }])
  const gov = new CapabilityGovernorService(new Context(), { dynamicRuntime: dynamic, profileRuntime: profile })

  const items = await gov.list(AGENT)
  assert.equal(items.length, 1)
  assert.equal(items[0].kind, 'dynamic-cordis')

  const item = await gov.get(AGENT, 'dup')
  assert.equal(item.kind, 'dynamic-cordis')
  assert.equal(item.kind, items[0].kind)
})
