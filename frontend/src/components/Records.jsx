import { useEffect, useState, useRef } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'

import { CopyId, Fields, Json } from './common/UI'
import { replayDelivery } from '../api/customer'
import { useWorkspace } from '../context/workspace'

function time(value) {
  return value ? new Date(value).toLocaleString() : '—'
}

export function Status({ value }) {
  return <span className={'badge ' + value}>{value.replace('_', ' ').toLowerCase()}</span>
}

function Countdown({ date }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <small> · due in ~{Math.max(0, Math.ceil((Date.parse(date) - now) / 1000))} s</small>
}

export function Records({ rows, calls, compact, base = calls ? '/calls' : '/deliveries' }) {
  if (!rows.length) return <p className="empty">{calls ? 'No completed calls yet.' : 'No matching deliveries.'}</p>
  const columns = calls ? ['Provider event', 'Started', 'Received'] :
    ['Event ID', 'Internal call ID', 'Event type', 'Replays', 'Last attempt', 'Next attempt', 'Delivered']
  return <div className="scroll"><table>
    <thead><tr>
      <th>Provider call</th><th>Status</th>
      {calls ? <th>Duration</th> : <><th>Attempts</th><th>Latest error</th></>}
      <th>{calls ? 'Ended' : 'Created'}</th>
      {!compact && columns.map(col => <th key={col}>{col}</th>)}
      <th>Details</th>
    </tr></thead>
    <tbody>{rows.map(row => <tr key={row.id}>
      <td><Link to={base + '/' + row.id}>{calls ? row.providerCallId : row.payload.callId}</Link></td>
      <td><Status value={calls ? 'COMPLETED' : row.status} /></td>
      {calls ? <td>{row.durationSeconds} s</td> :
        <><td>{row.attempts} / {row.maxAttempts}</td><td>{row.lastError || '—'}</td></>}
      <td>{time(calls ? row.endedAt : row.createdAt)}</td>
      {!compact && (calls ? <>
        <td>{row.providerEventId}</td><td>{time(row.startedAt)}</td><td>{time(row.createdAt)}</td>
      </> : <>
        <td><CopyId value={row.eventId}/></td><td><Link to={'/calls/' + row.callId}>{row.callId}</Link></td>
        <td>{row.payload.eventType}</td><td>{row.replayCount}</td><td>{time(row.lastAttemptAt)}</td>
        <td>{['PENDING', 'RETRYING'].includes(row.status) ? time(row.nextAttemptAt) : '—'}</td><td>{time(row.deliveredAt)}</td>
      </>)}
      <td><Link to={base + '/' + row.id}>View details</Link></td>
    </tr>)}</tbody>
  </table></div>
}

export function CallDetail({ call, related }) {
  return <>
    <section><h2>{call.providerCallId} <Status value="COMPLETED" /></h2>
      <Fields values={{
        'Duration': call.durationSeconds + ' s', 'Started': time(call.startedAt),
        'Ended': time(call.endedAt), 'Received': time(call.createdAt),
        'Internal call ID': <CopyId value={call.id}/>, 'Provider event': <CopyId value={call.providerEventId}/>,
        'Workspace ID': <CopyId value={call.workspaceId}/>, 'Provider call ID': <CopyId value={call.providerCallId}/>,
      }} />
    </section>
    <section><h2>Related webhook</h2>
      <Records compact rows={related ? [related] : []} />
    </section>
  </>
}

export function DeliveryDetail({ delivery, refresh, isFresh }) {
  const { session } = useWorkspace()
  const [isReplaying, setIsReplaying] = useState(false)
  const replayController = useRef(null)
  const eligible = delivery.status === 'DEAD_LETTER' && delivery.workspaceId === session.id

  useEffect(() => () => {
    replayController.current?.abort()
    replayController.current = null
  }, [])

  async function handleReplay() {
    if (!eligible || !isFresh || replayController.current) return
    const controller = new AbortController()
    replayController.current = controller
    setIsReplaying(true)
    try {
      await replayDelivery(delivery.id, session.key, controller.signal)
      if (!controller.signal.aborted) toast.success('Webhook replay scheduled successfully.')
    } catch (error) {
      if (!controller.signal.aborted) toast.error(error.message)
    } finally {
      if (replayController.current === controller) {
        replayController.current = null
        refresh()
        setIsReplaying(false)
      }
    }
  }

  return <section>
    <div className="bar">
      <h2>Outgoing webhook <Status value={delivery.status} /></h2>
      <div className="actions">
        <button onClick={refresh}>Refresh delivery</button>
        {eligible && (
          <button disabled={isReplaying || !isFresh} onClick={handleReplay}>
            {isReplaying ? 'Scheduling...' : 'Replay'}
          </button>
        )}
      </div>
    </div>
    <Fields values={{
      'Provider call': <Link to={'/calls/' + delivery.callId}>{delivery.payload.callId}</Link>,
      'Attempts': delivery.attempts + ' / ' + delivery.maxAttempts,
      'Latest error': delivery.lastError, 'Created': time(delivery.createdAt),
      'Last attempt': time(delivery.lastAttemptAt),
      'Next attempt': ['PENDING', 'RETRYING'].includes(delivery.status) ?
        <>{time(delivery.nextAttemptAt)}<Countdown date={delivery.nextAttemptAt}/></> : '—',
      'Delivered': time(delivery.deliveredAt), 'Replay count': delivery.replayCount,
      'Delivery ID': <CopyId value={delivery.id}/>, 'Outgoing event ID': <CopyId value={delivery.eventId}/>,
      'Workspace ID': <CopyId value={delivery.workspaceId}/>, 'Internal call ID': <CopyId value={delivery.callId}/>,
      'Updated': time(delivery.updatedAt),
    }} />
    <details><summary>Stored payload</summary><Json value={delivery.payload}/></details>
  </section>
}
