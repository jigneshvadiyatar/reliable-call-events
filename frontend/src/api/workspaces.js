export function validName(value) {
  const name = value.trim()
  return name.length > 0 && name.length <= 100 && !/\p{Cc}/u.test(name)
}

async function post(path, body, headers, signal) {
  const response = await fetch('/api/workspaces' + path, {
    method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  }).catch(error => {
    throw new Error('Request outcome unknown. Check the workspace before retrying.', { cause: error })
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || !result?.data) {
    const reason = { 401: 'Reconnect with your current customer key.', 403: 'Use the configured local origin.',
      404: 'Workspace unavailable. Check the local server and active workspace.', 429: 'Try again shortly.' }
    throw new Error(result?.message || reason[response.status] || 'Cannot confirm the operation. Check the local API.')
  }
  return result.data
}

export const previewWorkspace = signal => post('/preview', {}, {}, signal)

export function createWorkspace(name, operator, { id, proof }, signal) {
  if (!validName(name)) throw new Error('Enter a workspace name of 1–100 characters.')
  return post('', { name: name.trim(), preview: { id, proof } }, { 'X-Operator-Key': operator }, signal)
}

export function rotateKey(session, kind, signal) {
  return post('/' + session.id + '/rotate-' + kind + '-key', {}, { 'X-API-Key': session.key }, signal)
}
