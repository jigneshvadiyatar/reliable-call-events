import { get, deliveries } from './customer.js'

// Native HTTP authentication keeps developer credentials out of React.
export async function developer(key, action, payload, signal) {
  const response = await fetch('/developer/' + action, {
    method: 'POST', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(35000)]),
    headers: { 'Content-Type': 'application/json', 'X-API-Key': key },
    body: JSON.stringify(payload),
  })
  if (!response.ok) {
    const reason = { 400: 'Invalid input', 401: 'Developer authorization required',
      403: 'Use the configured loopback origin', 429: 'Request limit reached. Try again shortly.' }
    const body = await response.json().catch(() => null)
    throw new Error(response.status + ' · ' + (body?.message || reason[response.status] || 'Developer tools unavailable'))
  }
  return response.json()
}

async function snapshot(key, signal) {
  const [usage, jobs] = await Promise.all([get('/usage', key, signal), get(deliveries + '?limit=1', key, signal)])
  return {
    'Total calls': usage.data.totalCalls,
    'Total duration (s)': usage.data.totalDurationSeconds,
    'Delivery records': jobs.pagination.total,
  }
}

export async function simulate(session, payload, count, signal) {
  const before = await snapshot(session.key, signal)
  const results = await Promise.allSettled(Array.from({ length: count }, async () => {
    const start = performance.now()
    const response = await developer(session.key, 'send', payload, signal)
    return { ...response, ms: Math.round(performance.now() - start) }
  }))
  signal.throwIfAborted()
  const responses = results.map(result => result.status === 'fulfilled' ? result.value : { error: result.reason.message })
  const id = responses.find(item => item.body?.data?.id)?.body.data.id
  const report = { payload: { ...payload, workspaceId: session.id }, before, responses }
  try {
    report.after = await snapshot(session.key, signal)
    if (id) report.call = (await get('/calls/' + id, session.key, signal)).data
  } catch (error) {
    report.error = error.message
  }
  signal.throwIfAborted()
  return report
}

