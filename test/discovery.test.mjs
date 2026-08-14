import assert from 'node:assert/strict'
import test from 'node:test'
import { buildDescriptor, inferRisk, inferTags, parseExplicitCapabilities } from '../lib/discovery.js'

test('inferRisk defaults to read', () => {
  assert.equal(inferRisk('github pull request read'), 'read')
})

test('inferRisk flags write verbs as local-write', () => {
  assert.equal(inferRisk('filesystem write delete create'), 'local-write')
})

test('inferRisk flags remote write verbs as external-write', () => {
  assert.equal(inferRisk('github pull request write'), 'external-write')
  assert.equal(inferRisk('database query update'), 'external-write')
})

test('inferTags splits and dedupes id', () => {
  assert.deepEqual(inferTags('github.pull-request_write'), ['github', 'pull', 'request', 'write'])
})

test('buildDescriptor maps id/pluginId/kind and derives risk/tags', () => {
  const d = buildDescriptor({
    id: 'github.pr.write',
    pluginId: 'github-plugin',
    kind: 'profile',
    title: 'GitHub PR',
    description: 'write pull requests',
  })
  assert.equal(d.id, 'github.pr.write')
  assert.equal(d.pluginId, 'github-plugin')
  assert.equal(d.kind, 'profile')
  assert.equal(d.risk, 'external-write')
  assert.deepEqual(d.tags, ['github', 'pr', 'write'])
})

test('buildDescriptor uses declared risk over inference', () => {
  const d = buildDescriptor({
    id: 'files.write',
    pluginId: 'p',
    kind: 'profile',
    title: 'Files',
    description: 'write files',
    risk: 'read',
  })
  assert.equal(d.risk, 'read')
})

test('parseExplicitCapabilities keeps valid entries and drops invalid ones', () => {
  const parsed = parseExplicitCapabilities([
    { id: 'a.read', risk: 'read' },
    { id: 'b.write', description: 'write', risk: 'local-write' },
    { nope: true },
    { id: '' },
    { id: 'c', risk: 'bogus' },
    'not-an-object',
    null,
  ])
  assert.deepEqual(parsed, [
    { id: 'a.read', risk: 'read' },
    { id: 'b.write', description: 'write', risk: 'local-write' },
    { id: 'c' },
  ])
})

test('parseExplicitCapabilities returns empty for non-array input', () => {
  assert.deepEqual(parseExplicitCapabilities(undefined), [])
  assert.deepEqual(parseExplicitCapabilities({ capabilities: [] }), [])
})
