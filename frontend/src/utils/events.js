export function generate(duration = 120, end = Date.now()) {
  return {
    eventType: 'call.completed',
    eventId: 'evt_' + crypto.randomUUID(),
    callId: 'call_' + crypto.randomUUID().slice(0, 12),
    durationSeconds: duration,
    startedAt: new Date(end - duration * 1000).toISOString(),
    endedAt: new Date(end).toISOString(),
  }
}

export function validate(event) {
  if (![event.callId, event.eventId].every(id => id.trim().length && id.length <= 255)) {
    throw new Error('Use IDs between 1 and 255 characters.')
  }
  const duration = event.durationSeconds
  if (!Number.isInteger(duration) || duration < 0 || duration > 2147483647) {
    throw new Error('Duration must be an integer between 0 and 2147483647 seconds.')
  }
  for (const value of [event.startedAt, event.endedAt]) {
    const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/
    if (!iso.test(value) || !Number.isFinite(Date.parse(value)) ||
        new Date(value.slice(0, 10)).toISOString().slice(0, 10) !== value.slice(0, 10)) {
      throw new Error('Enter valid ISO timestamps with a timezone, e.g. 2026-12-15T10:00:00Z.')
    }
  }
  if (Date.parse(event.endedAt) < Date.parse(event.startedAt)) throw new Error('End time must follow or equal start time.')
  return { ...event, eventId: event.eventId.trim(), callId: event.callId.trim() }
}

export function scenario(action, form, previous) {
  if (action === 'duplicate') return previous
  if (action === 'conflict') return { ...previous, durationSeconds: previous.durationSeconds === 0 ? 1 : previous.durationSeconds - 1 }
  const payload = validate(form)
  if (action === 'concurrent') return generate(payload.durationSeconds)
  if (action === 'late') return generate(payload.durationSeconds, Math.min(Date.now(), Date.parse(previous.endedAt)) - 86400000)
  return payload
}
