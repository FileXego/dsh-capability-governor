import assert from 'node:assert/strict'
import test from 'node:test'
import { CapabilityPolicyStore, decideRelease, decideRequest } from '../lib/policy.js'

test('request policy is explicit and complete', () => {
  assert.equal(decideRequest('off'), 'deny')
  assert.equal(decideRequest('ask'), 'ask')
  assert.equal(decideRequest('auto'), 'activate')
  assert.equal(decideRequest('on'), 'activate')
})

test('human pin dominates model release', () => {
  assert.equal(decideRelease('on'), 'retain')
  assert.equal(decideRelease('auto'), 'deactivate')
  assert.equal(decideRelease('ask'), 'deactivate')
  assert.equal(decideRelease('off'), 'deactivate')
})

test('policy store defaults to ask', () => {
  const store = new CapabilityPolicyStore()
  assert.equal(store.get('github'), 'ask')
})

test('policy store set/get round-trips', async () => {
  const store = new CapabilityPolicyStore()
  await store.set('github', 'auto')
  assert.equal(store.get('github'), 'auto')
})

test('policy store loads only valid modes', () => {
  const store = new CapabilityPolicyStore()
  store.load({ github: 'on', web: 'bogus', db: 42 })
  assert.equal(store.get('github'), 'on')
  assert.equal(store.get('web'), 'ask')
  assert.equal(store.get('db'), 'ask')
})

test('policy store write-through persist', async () => {
  const store = new CapabilityPolicyStore()
  const writes = []
  store.attach(async (id, mode) => writes.push([id, mode]))
  await store.set('github', 'off')
  assert.deepEqual(writes, [['github', 'off']])
})
