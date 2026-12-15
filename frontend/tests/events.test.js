import test from 'node:test'
import assert from 'node:assert/strict'
import { generate, scenario, validate } from '../src/utils/events.js'
import { get, parsePage, replayDelivery } from '../src/api/customer.js'
import { validName, createWorkspace, rotateKey } from '../src/api/workspaces.js'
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

test('customer reads use GET and replay schedules the same delivery without a body', async t => {
  const controller = new AbortController()
  const data = { id: 'delivery', eventId: 'outgoing' }
  const requests = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers['X-API-Key'], 'customer')
    assert.equal(options.body, undefined)
    if (options.method === 'GET') return Response.json({ data })
    assert.equal(options.method, 'POST')
    assert.equal(url, '/api/webhook-deliveries/delivery/replay')
    return Response.json({ success: true, data }, { status: 202 })
  })
  const result = await get('/webhook-deliveries/delivery', 'customer', controller.signal)
  assert.deepEqual((await replayDelivery(result.data.id, 'customer', controller.signal)).data, data)
  assert.equal(requests.mock.callCount(), 2)
  controller.abort()
  for (const call of requests.mock.calls) assert.ok(call.arguments[1].signal.aborted)
})

test('replay distinguishes server errors and rejects unconfirmed responses', async t => {
  let status
  t.mock.method(globalThis, 'fetch', async () => Response.json({}, { status }))
  for (const [code, message] of [
    [400, /Invalid delivery ID/], [401, /customer API key/], [404, /not found/],
    [409, /no longer eligible/], [500, /Server error/], [200, /confirm/], [202, /confirm/],
  ]) {
    status = code
    await assert.rejects(replayDelivery('delivery', 'key', new AbortController().signal), message)
  }
})

test('uncertain replay outcomes never trigger an automatic resubmission', async t => {
  const requests = t.mock.method(globalThis, 'fetch', async () => {
    throw new DOMException('Timed out', 'TimeoutError')
  })
  await assert.rejects(replayDelivery('id', 'key', new AbortController().signal), /timed out.*unknown/)
  requests.mock.mockImplementation(async () => { throw new TypeError('Offline') })
  await assert.rejects(replayDelivery('id', 'key', new AbortController().signal), /Network error.*unknown/)
  assert.equal(requests.mock.callCount(), 2)
})

test('history pages accept canonical integers within the API limit', () => {
  for (const value of [null, '', '-2', '0', '2.5', '1e3', '0x10', 'abc', 'Infinity', '100001']) {
    assert.equal(parsePage(value), 1)
  }
  for (const page of [1, 2, 99999, 100000]) assert.equal(parsePage(String(page)), page)
})

test('creation validates names and submits the server preview without accepting a URL', async t => {
  for (const invalid of ['', '   ', 'a'.repeat(101), 'one\ntwo']) assert.equal(validName(invalid), false)
  assert.equal(validName('  Care Center  '), true)
  const signal = new AbortController().signal
  const preview = { id: 'uuid', proof: 'signature', webhookUrl: 'ignored' }
  assert.throws(() => createWorkspace(' ', 'operator', preview, signal))
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/workspaces')
    assert.equal(options.headers['X-Operator-Key'], 'operator')
    assert.deepEqual(JSON.parse(options.body), { name: 'Clinic', preview: { id: 'uuid', proof: 'signature' } })
    assert.equal(options.cache, 'no-store')
    return Response.json({ data: { id: 'uuid' } }, { status: 201 })
  })
  assert.equal((await createWorkspace(' Clinic ', 'operator', preview, signal)).id, 'uuid')
})

test('rotation uses the customer key without resubmitting on a lost response', async t => {
  const requests = t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('Offline') })
  await assert.rejects(rotateKey({ id: 'workspace', key: 'owner' }, 'provider', new AbortController().signal), /unknown/)
  assert.equal(requests.mock.callCount(), 1)
  const [url, options] = requests.mock.calls[0].arguments
  assert.equal(url, '/api/workspaces/workspace/rotate-provider-key')
  assert.equal(options.headers['X-API-Key'], 'owner')
  assert.equal(options.method, 'POST')
})
