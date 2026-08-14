import assert from 'node:assert/strict'
import test from 'node:test'
import { buildDescriptor, inferRisk, inferTags } from '../lib/discovery.js'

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

test('buildDescriptor maps id to pluginId and derives risk/tags', () => {
  const d = buildDescriptor({
    id: 'github.pr.write',
    pluginId: 'github-plugin',
    title: 'GitHub PR',
    description: 'write pull requests',
  })
  assert.equal(d.id, 'github.pr.write')
  assert.equal(d.pluginId, 'github-plugin')
  assert.equal(d.risk, 'external-write')
  assert.deepEqual(d.tags, ['github', 'pr', 'write'])
})
