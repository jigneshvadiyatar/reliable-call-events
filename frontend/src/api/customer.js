export const deliveries = '/webhook-deliveries'
export const statuses = ['PENDING', 'PROCESSING', 'RETRYING', 'DELIVERED', 'DEAD_LETTER']

export async function request(path, key, signal) {
  const response = await fetch('/api' + path, {
    headers: { 'X-API-Key': key },
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    cache: 'no-store', redirect: 'error',
  })
  const body = await response.json().catch(() => null)
  if (!body) throw new Error('API unavailable. Check the local server.')
  return { status: response.status, body }
}

export async function get(path, key, signal) {
  const { status, body } = await request(path, key, signal)
  if (status === 401) throw new Error('401 · Check your customer API key and reconnect.')
  if (status !== 200 || !body.data) throw new Error(status + ' · ' + (body.message || 'Request failed'))
  return body
}

export async function loadView(session, view, signal) {
  const read = path => get(path, session.key, signal)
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
