import test from 'node:test'
import assert from 'node:assert/strict'
import { generate, scenario, validate } from '../src/utils/events.js'
import { simulate } from '../src/api/developer.js'

test('form validates calendar, timezone, ordering, IDs and duration', () => {
  const form = generate(0)
  assert.deepEqual(validate(form), form)
  for (const patch of [{ callId: ' ' }, { eventId: 'a'.repeat(256) }, { durationSeconds: -1 },
    { durationSeconds: 1.5 }, { durationSeconds: 2147483648 }, { durationSeconds: '' },
    { startedAt: '2026-02-30T01:00:00Z' }, { startedAt: '2026-02-01T01:00:00' },
    { endedAt: '2020-01-01T00:00:00Z' }]) {
    assert.throws(() => validate({ ...form, ...patch }))
  }
})

test('duplicate is immutable across edits and conflict changes only duration', () => {
  const saved = Object.freeze(generate())
  const form = generate(60)
  assert.deepEqual(scenario('duplicate', form, saved), saved)
  assert.deepEqual(scenario('conflict', form, saved), { ...saved, durationSeconds: 119 })
})

test('late scenario predates the accepted event and concurrent scenario has fresh IDs', () => {
  const saved = generate(120, Date.parse('2025-01-01T00:00:00Z'))
  const late = scenario('late', generate(), saved)
  assert.ok(late.endedAt < saved.startedAt)
  assert.notEqual(late.eventId, saved.eventId)
  assert.notEqual(scenario('concurrent', saved).callId, saved.callId)
})

test('simulator submits identical bodies in parallel and keeps individual results', async t => {
  const bodies = []
  let release
  const ready = new Promise(resolve => { release = resolve })
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.startsWith('/developer')) {
      const index = bodies.push(options.body)
      if (index === 5) release()
      await ready
      return Response.json({ status: index === 1 ? 201 : 200, body: { duplicate: index !== 1 } })
    }
    return Response.json({ data: { totalCalls: 10, totalDurationSeconds: '9007199254740993' }, pagination: { total: 10 } })
  })
  const result = await simulate({ tenant: 'bank', id: 'test' }, generate(), 5, new AbortController().signal)
  assert.equal(new Set(bodies).size, 1)
  assert.deepEqual(result.responses.map(item => item.status), [201, 200, 200, 200, 200])
  assert.equal(result.before['Total duration (s)'], '9007199254740993')
})
