import assert from 'node:assert/strict'
import test from 'node:test'
import { ProfileRuntime } from '../lib/runtime.js'

const AGENT = { session: { id: 'agent-1' } }

function entry(id, { disabled = false, fiberState = 2, config, name = `@demo/${id}` } = {}) {
  return {
    disabled,
    options: { id, name, group: false, config },
    fiber: fiberState === null ? undefined : { state: fiberState },
  }
}

function loader(entries) {
  return {
    *entries() {
      for (const e of entries) yield e
    },
  }
}

function runtime(entries) {
  return new ProfileRuntime({ get: (name) => (name === 'loader' ? loader(entries) : undefined) })
}

test('list exposes declared capabilities with stable ids', async () => {
  const rt = runtime([
    entry('tool-web', {
      config: {
        capabilities: [
          { id: 'web.search', description: 'Search the web', risk: 'read' },
          { id: 'web.fetch', description: 'Fetch a URL', risk: 'external-write' },
        ],
      },
    }),
  ])

  const list = await rt.list(AGENT)
  assert.deepEqual(list.map((d) => d.id).sort(), ['web.fetch', 'web.search'])
  const search = list.find((d) => d.id === 'web.search')
  assert.equal(search.pluginId, 'tool-web')
  assert.equal(search.kind, 'profile')
  assert.equal(search.risk, 'read')
})

test('list skips entries without capabilities and invalid entries', async () => {
  const rt = runtime([
    entry('plain', { config: {} }),
    entry('bad', { config: { capabilities: [{ nope: true }, { id: '' }, { id: 'ok' }] } }),
  ])

  const list = await rt.list(AGENT)
  assert.deepEqual(list.map((d) => d.id), ['ok'])
})

test('declared risk wins; missing risk falls back to inference', async () => {
  const rt = runtime([
    entry('a', { config: { capabilities: [{ id: 'a.read', description: 'read only' }] } }),
    entry('b', { config: { capabilities: [{ id: 'b.write', description: 'write files', risk: 'local-write' }] } }),
  ])

  const list = await rt.list(AGENT)
  assert.equal(list.find((d) => d.id === 'a.read').risk, 'read')
  assert.equal(list.find((d) => d.id === 'b.write').risk, 'local-write')
})

test('state reflects fiber phase and disabled', async () => {
  const rt = runtime([
    entry('active', { fiberState: 2, config: { capabilities: [{ id: 'cap.a' }] } }),
    entry('failed', { fiberState: 3, config: { capabilities: [{ id: 'cap.f' }] } }),
    entry('disabled', { disabled: true, fiberState: null, config: { capabilities: [{ id: 'cap.d' }] } }),
  ])

  assert.equal(await rt.state(AGENT, 'cap.a'), 'active')
  assert.equal(await rt.state(AGENT, 'cap.f'), 'failed')
  assert.equal(await rt.state(AGENT, 'cap.d'), 'inactive')
  assert.equal(await rt.state(AGENT, 'unknown'), 'inactive')
})

test('activate returns already-active for an active provider', async () => {
  const rt = runtime([
    entry('tool-web', { fiberState: 2, config: { capabilities: [{ id: 'web.search' }] } }),
  ])
  const result = await rt.activate(AGENT, 'web.search')
  assert.equal(result.status, 'already-active')
})

test('activate throws for a disabled provider', async () => {
  const rt = runtime([
    entry('tool-web', { disabled: true, fiberState: null, config: { capabilities: [{ id: 'web.search' }] } }),
  ])
  await assert.rejects(() => rt.activate(AGENT, 'web.search'), /disabled in the composition/)
})

test('deactivate is an intent-only no-op', async () => {
  const rt = runtime([
    entry('tool-web', { config: { capabilities: [{ id: 'web.search' }] } }),
  ])
  const result = await rt.deactivate(AGENT, 'web.search')
  assert.equal(result.ok, true)
})
