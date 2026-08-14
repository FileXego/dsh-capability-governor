import assert from 'node:assert/strict'
import test from 'node:test'
import { DynamicCordisRuntime } from '../lib/runtime.js'

const AGENT = { session: { id: 'agent-1' } }

function pkg(packageId = 'pkg-1', overrides = {}) {
  return {
    packageId,
    name: 'Demo Echo',
    purpose: 'Echo a string back.',
    hasHostHalf: true,
    hasClientHalf: false,
    ...overrides,
  }
}

function row(pluginId, overrides = {}) {
  return {
    pluginId,
    agentId: 'agent-1',
    packages: [pkg()],
    currentPackageId: 'pkg-1',
    ...overrides,
  }
}

function runtime(rows) {
  const calls = { run: [], stop: [] }
  const runner = {
    inventory: () => rows,
    run: async (agent, pluginId, packageId, mode, signal) => {
      calls.run.push({ pluginId, packageId, mode, signal })
      return { ok: true, status: 'running' }
    },
    stop: async (agent, pluginId) => {
      calls.stop.push({ pluginId })
      return { ok: true }
    },
  }
  const rt = new DynamicCordisRuntime({ dynamicCordisRunner: runner })
  return { rt, calls, runner }
}

test('list maps inventory rows to descriptors', async () => {
  const { rt } = runtime([row('governor_demo_echo')])
  const list = await rt.list(AGENT)
  assert.equal(list.length, 1)
  assert.equal(list[0].id, 'governor_demo_echo')
  assert.equal(list[0].pluginId, 'governor_demo_echo')
  assert.equal(list[0].title, 'Demo Echo')
  assert.equal(list[0].description, 'Echo a string back.')
  assert.equal(list[0].risk, 'read')
  assert.deepEqual(list[0].tags, ['governor', 'demo', 'echo'])
})

test('list filters to the calling agent only', async () => {
  const { rt } = runtime([row('mine'), row('theirs', { agentId: 'agent-2' })])
  const list = await rt.list(AGENT)
  assert.deepEqual(list.map((d) => d.id), ['mine'])
})

test('state: no run is inactive', async () => {
  const { rt } = runtime([row('x')])
  assert.equal(await rt.state(AGENT, 'x'), 'inactive')
})

test('state: active run is active', async () => {
  const { rt } = runtime([row('x', { activeRun: { pluginRunId: 'r1', packageId: 'pkg-1' } })])
  assert.equal(await rt.state(AGENT, 'x'), 'active')
})

test('state: transitional run without active is starting', async () => {
  const { rt } = runtime([row('x', { latestRun: { status: 'awaiting-approval', packageId: 'pkg-1' } })])
  assert.equal(await rt.state(AGENT, 'x'), 'starting')
})

test('state: failed run is failed', async () => {
  const { rt } = runtime([row('x', { latestRun: { status: 'failed', packageId: 'pkg-1' } })])
  assert.equal(await rt.state(AGENT, 'x'), 'failed')
})

test('state: unknown id is inactive', async () => {
  const { rt } = runtime([row('x')])
  assert.equal(await rt.state(AGENT, 'nope'), 'inactive')
})

test('activate runs the active/current package with mode run', async () => {
  const { rt, calls } = runtime([row('x')])
  const result = await rt.activate(AGENT, 'x')
  assert.equal(result.status, 'running')
  assert.equal(calls.run.length, 1)
  assert.equal(calls.run[0].pluginId, 'x')
  assert.equal(calls.run[0].packageId, 'pkg-1')
  assert.equal(calls.run[0].mode, 'run')
})

test('activate already-active short-circuits without running', async () => {
  const { rt, calls } = runtime([row('x', { activeRun: { pluginRunId: 'r1', packageId: 'pkg-1' } })])
  const result = await rt.activate(AGENT, 'x')
  assert.equal(result.status, 'already-active')
  assert.equal(calls.run.length, 0)
})

test('activate surfaces a not-ok run as an error', async () => {
  const { rt, runner } = runtime([row('x')])
  runner.run = async () => ({ ok: false, message: 'host-half-failed' })
  await assert.rejects(() => rt.activate(AGENT, 'x'), /host-half-failed/)
})

test('activate awaiting-approval returns that status', async () => {
  const { rt, runner } = runtime([row('x')])
  runner.run = async () => ({ ok: true, status: 'awaiting-approval' })
  const result = await rt.activate(AGENT, 'x')
  assert.equal(result.status, 'awaiting-approval')
})

test('deactivate calls stop', async () => {
  const { rt, calls } = runtime([row('x')])
  const result = await rt.deactivate(AGENT, 'x')
  assert.equal(result.ok, true)
  assert.deepEqual(calls.stop, [{ pluginId: 'x' }])
})
