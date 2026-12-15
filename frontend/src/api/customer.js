export const deliveries = '/webhook-deliveries'
export const statuses = ['PENDING', 'PROCESSING', 'RETRYING', 'DELIVERED', 'DEAD_LETTER']

export async function request(path, key, signal, method = 'GET') {
  const response = await fetch('/api' + path, {
    method,
    headers: { 'X-API-Key': key },
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    cache: 'no-store', redirect: 'error',
  })
  const body = await response.json().catch(() => null)
  if (!body && method === 'GET') throw new Error('API unavailable. Check the local server.')
  return { status: response.status, body }
}

export async function get(path, key, signal) {
  const { status, body } = await request(path, key, signal)
  if (status === 401) throw new Error('401 · Check your customer API key and reconnect.')
  if (status !== 200 || !body.data) throw new Error(status + ' · ' + (body.message || 'Request failed'))
  return body
}

export async function replayDelivery(id, key, signal) {
  const path = deliveries + '/' + encodeURIComponent(id) + '/replay'
  let response
  try {
    response = await request(path, key, signal, 'POST')
  } catch (error) {
    if (signal.aborted) throw error
    const reason = error.name === 'TimeoutError' ? 'Request timed out' : 'Network error'
    throw new Error(reason + '. Replay outcome unknown. Refreshing delivery.', { cause: error })
  }

  const { status, body } = response
  if (status === 400) throw new Error('Invalid delivery ID.')
  if (status === 401) throw new Error('Invalid customer API key. Please reconnect.')
  if (status === 404) throw new Error('Delivery not found in this workspace.')
  if (status === 409) throw new Error('Delivery is no longer eligible for replay.')
  if (status === 500) throw new Error('Server error while scheduling replay. Refreshing delivery.')
  if (status !== 202 || !body?.success || body.data?.id !== id) {
    throw new Error('Could not confirm replay. Refreshing delivery.')
  }
  return body
}

export const maxPage = 100000

export function parsePage(value) {
  const page = Number(value)
  return Number.isInteger(page) && page >= 1 && page <= maxPage && String(page) === value ? page : 1
}

export async function loadView(key, view, signal) {
  const read = path => get(path, key, signal)
  const { section, id, page, status } = view
  if (section === 'Overview') {
    const [stats, calls, recent] = await Promise.all([
      read('/dashboard/stats'), read('/calls?limit=5'), read(deliveries + '?limit=5'),
    ])
    return { ...stats.data, calls: calls.data, recent: recent.data }
  }
  const calls = section === 'Calls'
  const base = calls ? '/calls' : deliveries
  if (id) {
    const { data } = await read(base + '/' + encodeURIComponent(id))
    if (!calls) return { delivery: data }
    const related = await read(deliveries + '?limit=1&callId=' + encodeURIComponent(data.id))
    return { call: data, related: related.data[0] }
  }
  const query = new URLSearchParams({ page, limit: 15 })
  if (status && !calls) query.set('status', status)
  return read(base + (section === 'Dead Letter Queue' ? '/dead-letter' : '') + '?' + query)
}
