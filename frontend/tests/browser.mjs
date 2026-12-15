// Uses the same four services with disposable test workspaces on kernel-selected ports.
import { chromium } from 'playwright-core'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { verifyWorkspaces } from './workspaces.mjs'
import { browserFixture } from '../../backend/tests/browser-fixture.js'
import { generate } from '../src/utils/events.js'

const { base, a, b, regular, operator, restart, stop } = await browserFixture()
let browser
const errors = []
try {
  const submit = async (body, key = a, origin = base) => fetch(base + '/developer/send', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'X-API-Key': key },
    body: JSON.stringify(body),
  })
  assert.equal((await submit(generate(), 'invalid')).status, 401)
  assert.equal((await submit(generate(), regular)).status, 404)
  assert.equal((await submit(generate(), a, 'http://invalid.local')).status, 403)
  const api = async (key, url) => {
    const response = await fetch(base + '/api/' + url, { headers: { 'X-API-Key': key } })
    assert.equal(response.status, 200)
    return (await response.json()).data
  }
  const usage = key => api(key, 'usage')
  const jobs = key => api(key, 'webhook-deliveries')
  const before = await usage(a)
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  await verifyWorkspaces({ browser, base, operator, restart, usage, jobs, a })
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
  page.setDefaultTimeout(30000)
  page.setDefaultNavigationTimeout(75000)
  page.on('request', req => {
    if (req.url().endsWith('/developer/authorize')) errors.push('unexpected eligibility check')
    if (req.url().startsWith(base + '/developer/') && req.headers().authorization) errors.push('browser credential')
  })
  page.on('response', res => {
    if (res.headers()['www-authenticate']) errors.push('unexpected authentication challenge')
  })
  page.on('requestfailed', req => { if (!req.failure()?.errorText.includes('ABORTED')) console.log('Failed request', new URL(req.url()).pathname) })
  page.on('pageerror', err => { errors.push(err.name); console.log(err.name, err.stack?.split('\n')[1]) })
  page.on('request', req => { if (req.url().endsWith('/replay')) errors.push('unexpected mutation') })
  // Delay a real, already received response beyond the next workspace mount.
  await page.addInitScript(() => {
    const original = window.fetch
    window.fetch = async (...args) => {
      const result = await original(...args)
      if (window.delayNext && args[0] === window.delayNext) {
        window.delayNext = false
        const text = await result.text()
        window.receivedDelayed = true
        await new Promise(resolve => { window.releaseDelayed = resolve })
        window.returnedDelayed = true
        return new Response(text, { headers: { 'Content-Type': 'application/json' } })
      }
      return result
    }
  })
  const button = name => page.getByRole('button', { name, exact: true })
  const click = name => button(name).click()
  const nav = name => page.getByRole('link', { name, exact: true }).first().click()
  const text = (value, timeout = 16000) => page.getByText(value, { exact: false }).first().waitFor({ timeout })
  const active = page.getByLabel('Active workspace')
  await page.goto(base, { waitUntil: 'domcontentloaded' })
  console.log('Portal loaded')
  const key = page.getByLabel('Customer API key')
  await key.fill('wrong')
  await click('Connect')
  await text('401')
  await key.fill(a)
  await page.getByLabel('Workspace label').fill('ABC Hospital')
  await click('Connect')
  await text('Total calls')
  assert.deepEqual(await page.locator('nav a').allTextContents(), [
    'Overview', 'Calls', 'Event Simulator', 'Webhook Deliveries', 'Webhook Receiver',
    'Dead Letter Queue', 'Isolation Test', 'Workspace Settings',
  ])
  assert.equal(await button('Enable developer tools').count(), 0)
  await nav('Event Simulator')
  await click('New identifiers')
  await click('Reset form')
  await page.getByLabel('Duration (seconds)').fill('-1')
  await click('Send new event')
  await text('Duration must')
  await click('Reset form')
  await click('Send new event')
  await text('1 × HTTP 201')
  const id = (await api(a, 'calls'))[0].id
  const newCall = await api(a, 'calls/' + id)
  await nav('Overview')
  await text('Total calls')
  assert.equal(await page.locator('.metrics strong').first().innerText(), (before.totalCalls + 1).toLocaleString('en-US'))
  await page.locator('.charts').waitFor()
  await nav('Event Simulator')
  await click('Resend exact duplicate')
  await text('1 × HTTP 200')
  await text('Inspect call ' + id)
  assert.equal((await usage(a)).totalCalls, before.totalCalls + 1)
  await click('Send 5 concurrent copies')
  await text('4 × HTTP 200')
  assert.equal(await page.locator('details summary').filter({ hasText: 'via local API' }).count(), 5)
  const second = (await api(a, 'calls'))[0]
  await click('Send conflict')
  await text('1 × HTTP 409')
  await click('Send late event')
  await text('1 × HTTP 201')
  const lateId = (await page.getByText('Inspect call').getAttribute('href')).split('/').pop()
  assert.ok((await api(a, 'calls/' + lateId)).endedAt < second.endedAt)
  const after = await usage(a)
  assert.equal(after.totalCalls, before.totalCalls + 3)
  assert.equal(BigInt(after.totalDurationSeconds), BigInt(before.totalDurationSeconds) + 360n)
  const stats = await api(a, 'dashboard/stats')
  assert.equal(Object.values(stats.counts).reduce((n, value) => n + value, 0), after.totalCalls)
  console.log('201, exact duplicate, five concurrent copies, conflict, late call, aggregate totals verified')
  await nav('Calls')
  await page.getByRole('searchbox').fill(newCall.providerCallId)
  await page.evaluate(() => { window.delayNext = '/api/calls?page=1&limit=15' })
  await click('Refresh')
  await page.waitForFunction(() => window.receivedDelayed)
  await nav(newCall.providerCallId)
  await text('Related webhook')
  await page.evaluate(() => window.releaseDelayed())
  await page.waitForFunction(() => window.returnedDelayed)
  await text('Call details')
  await page.evaluate(() => { window.receivedDelayed = window.returnedDelayed = false })
  await nav(newCall.providerCallId)
  await text('Stored payload')
  await page.locator('.badge.DELIVERED').waitFor()
  assert.equal(await button('Replay').count(), 0)
  await page.goBack()
  await text('Related webhook')
  await page.goForward()
  await text('Delivery details')
  await nav('Webhook Receiver')
  const card = label => page.locator('section').filter({ has: page.getByRole('heading', { name: label, exact: true }) })
  const control = (label, name) => card(label).getByRole('button', { name, exact: true }).click()
  for (const [kind, status] of [['valid','200'], ['tampered','401'], ['expired','401'], ['duplicate','200, 200']]) {
    await control('ABC Hospital', kind)
    await card('ABC Hospital').getByText('HTTP ' + status).waitFor()
  }
  await text('Verified · Duplicate')
  await text('Verification failed')
  await nav('Add workspace')
  await key.fill(b)
  await page.getByLabel('Workspace label').fill('XYZ Bank')
  await click('Connect')
  await text('Total calls')
  await active.selectOption({ index: 0 })
  await text('Total calls')
  await page.evaluate(() => { window.delayNext = '/api/dashboard/stats' })
  await click('Refresh')
  await page.waitForFunction(() => window.receivedDelayed)
  await active.selectOption({ index: 1 })
  await text('Total calls')
  await page.evaluate(() => window.releaseDelayed())
  await page.waitForFunction(() => window.returnedDelayed)
  await sleep(350)
  assert.equal(await page.getByText(newCall.providerCallId).count(), 0)
  assert.equal(await page.locator('.metrics strong').first().innerText(), (await usage(b)).totalCalls.toLocaleString('en-US'))
  console.log('Signed probes, navigation and artificially delayed cross-workspace response verified')
  await nav('Webhook Receiver')
  await control('XYZ Bank', 'Failure · 500')
  await card('XYZ Bank').getByText('Available · failure').waitFor()
  await nav('Event Simulator')
  await click('Send new event')
  await text('1 × HTTP 201')
  const bankJob = (await jobs(b))[0]
  await nav('Webhook Deliveries')
  await page.getByLabel('Status').selectOption('RETRYING')
  await nav(bankJob.payload.callId)
  await text('due in')
  await text('HTTP 500')
  await text(bankJob.eventId)
  await page.locator('.badge.DEAD_LETTER').waitFor({ timeout: 65000 })
  assert.ok(await button('Replay').isEnabled())
  assert.equal((await api(b, 'webhook-deliveries/' + bankJob.id)).attempts, 5)
  await nav('Webhook Receiver')
  await control('XYZ Bank', 'Success · 200')
  await card('XYZ Bank').getByText('Available · success').waitFor()
  await nav('Dead Letter Queue')
  await nav(bankJob.payload.callId)
  await button('Replay').waitFor()
  assert.ok(await button('Replay').isEnabled())
  console.log('Retry countdown, five attempts, recovery and eligible dead-letter Replay verified')
  await nav('Webhook Receiver')
  await control('XYZ Bank', 'Timeout')
  await card('XYZ Bank').getByText('Available · timeout').waitFor()
  await nav('Event Simulator')
  await click('Send new event')
  await text('1 × HTTP 201')
  const timed = (await jobs(b))[0]
  await nav('Webhook Deliveries')
  await nav(timed.payload.callId)
  await text('Webhook request timed out', 30000)
  await nav('Webhook Receiver')
  await control('XYZ Bank', 'Success · 200')
  await card('XYZ Bank').getByText('Available · success').waitFor()
  await nav('Webhook Deliveries')
  await nav(timed.payload.callId)
  await page.locator('.badge.DELIVERED').waitFor({ timeout: 45000 })
  const recovered = await api(b, 'webhook-deliveries/' + timed.id)
  assert.equal(recovered.eventId, timed.eventId)
  assert.ok(recovered.attempts >= 2)
  assert.equal((await api(b, 'webhook-deliveries/' + bankJob.id)).status, 'DEAD_LETTER')
  console.log('Timeout and automatic retry recovery preserved event identity and left the dead letter untouched')
  // A separate browser context has only customer keys, without developer credentials.
  const owner = await browser.newPage()
  owner.on('pageerror', error => errors.push(error.name))
  await owner.goto(base)
  const ownerLink = name => owner.getByRole('link', { name, exact: true }).first().click()
  for (const token of [a, b]) {
    if (token === b) await ownerLink('Add workspace')
    await owner.getByLabel('Customer API key').fill(token)
    await owner.getByRole('button', { name: 'Connect', exact: true }).click()
    await owner.getByText('Total calls').waitFor()
  }
  assert.equal(await owner.getByText('Event Simulator').count(), 1)
  await ownerLink('Dead Letter Queue')
  await ownerLink(bankJob.payload.callId)
  const detail = 'webhook-deliveries/' + bankJob.id
  const detailUrl = base + '/api/' + detail
  const replayUrl = detailUrl + '/replay'
  const replay = owner.getByRole('button', { name: 'Replay', exact: true })
  const ready = () => owner.locator('button:enabled').filter({ hasText: /^Replay$/ }).waitFor()
  const doubleClick = () => replay.evaluate(button => { button.click(); button.click() })
  const posts = []
  owner.on('request', request => {
    if (request.url().endsWith('/replay')) posts.push([request.method(), request.url(), request.postData()])
  })
  const original = await api(b, detail)
  const totals = await usage(b)
  const count = (await jobs(b)).length
  await ready()
  for (const [token, target, expected] of [
    [b, 'invalid', 400], ['invalid', bankJob.id, 401], [a, bankJob.id, 404], [b, timed.id, 409],
  ]) {
    const result = await fetch(base + '/api/webhook-deliveries/' + target + '/replay', {
      method: 'POST', headers: { 'X-API-Key': token },
    })
    assert.equal(result.status, expected)
  }
  assert.deepEqual(await api(b, detail), original)

  // Lose the request and hold the next GET. Old dead-letter data must stay locked.
  let releaseRead
  const gate = new Promise(resolve => { releaseRead = resolve })
  await owner.route(replayUrl, async route => {
    await owner.route(detailUrl, async read => {
      await gate
      await read.fulfill({ status: 503, json: { message: 'Read unavailable' } })
    })
    await route.abort('failed')
  }, { times: 1 })
  await doubleClick()
  await owner.getByText('Network error. Replay outcome unknown.', { exact: false }).waitFor()
  assert.ok(await replay.isDisabled())
  releaseRead()
  await owner.getByRole('alert').filter({ hasText: 'Read unavailable' }).waitFor()
  assert.ok(await replay.isDisabled())
  await owner.unroute(detailUrl)
  await owner.getByRole('button', { name: 'Refresh delivery' }).click()
  await ready()
  assert.equal(posts.length, 1)

  await nav('Webhook Receiver')
  await control('XYZ Bank', 'Failure · 500')
  await card('XYZ Bank').getByText('Available · failure').waitFor()
  // Let the server commit before switching, then release the late response.
  await owner.evaluate(() => {
    const originalFetch = window.fetch
    window.fetch = async (url, options) => {
      const response = await originalFetch(url, options)
      if (!url.endsWith('/replay')) return response
      window.fetch = originalFetch
      window.replaySignal = options.signal
      const body = await response.text()
      await new Promise(resolve => { window.releaseReplay = resolve })
      return new Response(body, { status: response.status })
    }
  })
  const delayed = owner.waitForResponse(replayUrl)
  await doubleClick()
  assert.equal((await delayed).status(), 202)
  await owner.waitForFunction(() => window.releaseReplay !== undefined)
  assert.ok(await owner.getByRole('button', { name: 'Scheduling...' }).isDisabled())
  const switcher = owner.getByLabel('Active workspace')
  await switcher.selectOption({ index: 0 })
  await owner.getByText('Total calls').waitFor()
  await owner.waitForFunction(() => window.replaySignal.aborted)
  await owner.evaluate(() => window.releaseReplay())
  const success = owner.getByText('Webhook replay scheduled successfully.', { exact: true })
  await switcher.selectOption({ index: 1 })
  await ownerLink('Webhook Deliveries')
  await ownerLink(bankJob.payload.callId)
  await owner.locator('.badge.RETRYING').waitFor()
  assert.equal(await success.count(), 0)
  assert.equal(await replay.count(), 0)
  assert.equal(posts.length, 2)
  await owner.locator('.badge.DEAD_LETTER').waitFor({ timeout: 65000 })
  const failed = await api(b, detail)
  assert.equal(failed.replayCount, original.replayCount + 1)
  assert.equal(failed.attempts, 5)
  assert.match(failed.lastError, /HTTP 500/)
  await control('XYZ Bank', 'Success · 200')
  await card('XYZ Bank').getByText('Available · success').waitFor()
  const read = owner.waitForResponse(detailUrl)
  await owner.getByRole('button', { name: 'Refresh delivery' }).click()
  assert.equal((await read).status(), 200)
  await ready()
  const accepted = owner.waitForResponse(replayUrl)
  await doubleClick()
  const response = await accepted
  assert.equal(response.status(), 202)
  assert.equal((await response.json()).data.id, bankJob.id)
  await success.waitFor()
  await owner.locator('.badge.DELIVERED').waitFor()
  assert.equal(await replay.count(), 0)
  assert.deepEqual(posts, Array(3).fill(['POST', replayUrl, null]))
  const delivered = await api(b, detail)
  assert.equal(delivered.status, 'DELIVERED')
  assert.equal(delivered.attempts, 1)
  assert.equal(delivered.lastError, null)
  assert.equal(delivered.replayCount, failed.replayCount + 1)
  for (const field of ['id', 'callId', 'eventId', 'payload']) {
    assert.deepEqual(delivered[field], original[field])
  }
  const current = await usage(b)
  assert.equal(current.totalCalls, totals.totalCalls)
  assert.equal(current.totalDurationSeconds, totals.totalDurationSeconds)
  assert.equal((await jobs(b)).length, count)
  await card('XYZ Bank').locator('.receipt-log summary').first().filter({ hasText: 'Verified' }).waitFor()
  await owner.getByRole('link', { name: /← Webhook Deliveries/ }).click()
  await ownerLink(timed.payload.callId)
  await owner.getByText(timed.eventId, { exact: true }).waitFor()
  assert.equal(await owner.getByText(bankJob.eventId, { exact: true }).count(), 0)
  await owner.close()
  console.log('Customer replay verified: authorization, stale lock, cancellation, retry exhaustion, 202 to delivered, stable payload, IDs and usage')
  await nav('Isolation Test')
  for (const type of ['calls', 'webhook-deliveries']) {
    await page.getByLabel('Resource type').selectOption(type)
    await page.getByLabel('Recent records').selectOption({ index: 1 })
    await click('Test access')
    await text('Owner verification · HTTP 200')
    await text('HTTP 404 · Expected 404 · Match')
  }
  for (const [index, code] of [[0, 200], [2, 401]]) {
    await page.getByLabel('Source workspace').selectOption({ index })
    await page.getByLabel('Recent records').selectOption({ index: 1 })
    await click('Test access')
    await text('HTTP ' + code + ' · Expected ' + code + ' · Match')
  }
  await nav('Workspace Settings')
  await page.getByLabel('Display label').fill('Bank demo')
  await click('Save label')
  await text('Local label saved')
  await page.setViewportSize({ width: 390, height: 844 })
  await click('Toggle navigation')
  await nav('Overview')
  await text('Total calls')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  await click('Toggle navigation')
  await nav('Workspace Settings')
  await click('Disconnect workspace')
  await text('Total calls')
  assert.equal(await active.locator('option').count(), 1)
  console.log('Isolation 200/401/404, settings, disconnect and mobile overview verified')

  const missing = Math.max(0, 16 - after.totalCalls)
  for (let index = 0; index < missing; index++) {
    const seed = await submit(generate(60, Date.now() - 172800000))
    assert.equal((await seed.json()).status, 201)
  }
  await click('Toggle navigation')
  await nav('Calls')
  await click('Next')
  await text('Page 2 of')
  await click('Previous')
  await text('Page 1 of')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  await click('Toggle navigation')
  await nav('Webhook Deliveries')
  await click('Next')
  await text('Page 2 of')
  await click('Previous')
  await text('Page 1 of')
  console.log('Mobile pagination across persisted calls and deliveries verified')

  await page.setViewportSize({ width: 1440, height: 920 })
  for (const [path, corrected] of [
    ['/deliveries?page=-2&status=INVALID', '/deliveries?page=1'],
    ['/calls?page=100000', '/calls?page=2'],
  ]) {
    await page.evaluate(url => {
      history.pushState(null, '', url)
      window.dispatchEvent(new PopStateEvent('popstate'))
    }, path)
    await page.waitForURL(base + corrected)
    await text('Page ' + corrected.at(-1) + ' of')
  }
  await nav('Event Simulator')
  await page.route(base + '/developer/send', route => route.fulfill({
    status: 503, json: { message: 'One request unavailable' },
  }), { times: 1 })
  await click('Send 5 concurrent copies')
  await text('4 of 5 requests accepted.')
  await text('One request unavailable')
  assert.equal((await usage(a)).totalCalls, 17)
  console.log('Invalid URLs, out-of-range pages and partial simulator success verified')

  const customer = await browser.newPage()
  customer.on('pageerror', err => errors.push(err.name))
  customer.setDefaultTimeout(30000)
  await customer.goto(base)
  await customer.getByLabel('Customer API key').fill('invalid')
  await customer.getByRole('button', { name: 'Connect' }).click()
  await customer.getByText('401', { exact: false }).waitFor()
  await customer.getByLabel('Customer API key').fill(regular)
  await customer.getByRole('button', { name: 'Connect' }).click()
  await customer.getByText('Total calls').waitFor()
  const openPage = name => customer.getByRole('link', { name, exact: true }).click()
  await openPage('Event Simulator')
  await customer.getByRole('button', { name: 'Send new event', exact: true }).click()
  await customer.getByText('No receiver mapping for this workspace.', { exact: false }).waitFor()
  assert.equal((await usage(regular)).totalCalls, 0)
  await openPage('Webhook Receiver')
  await customer.getByText('No receiver mapping for this workspace.', { exact: false }).waitFor()
  assert.equal(await customer.getByRole('button', { name: 'Success · 200' }).count(), 0)
  await openPage('Isolation Test')
  await customer.getByLabel('Source workspace').waitFor()
  await customer.getByText('Connect another workspace', { exact: false }).waitFor()
  await customer.getByLabel('Target workspace').evaluate(select => {
    select.value = ''
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await customer.getByText('Select a connected target workspace to test access.').waitFor()
  await customer.getByRole('link', { name: 'Add workspace' }).click()
  await customer.getByLabel('Customer API key').fill(regular)
  await customer.getByRole('button', { name: 'Connect', exact: true }).click()
  await customer.getByText('Total calls').waitFor()
  assert.equal(await customer.getByLabel('Active workspace').locator('option').count(), 1)
  assert.deepEqual(errors, [])
  console.log('All pages, invalid key, and actionable receiver mapping errors verified')
} finally {
  await browser?.close()
  await stop()
}
