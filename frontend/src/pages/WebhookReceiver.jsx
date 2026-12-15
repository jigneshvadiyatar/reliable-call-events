import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import { useWorkspace } from '../context/workspace'
import { useAction } from '../hooks/useAction'
import { usePolling } from '../hooks/useView'
import { developer } from '../api/developer'
import { CopyId, Json } from '../components/common/UI'

function ReceiverCard({ session }) {
  const { label } = session
  const { busy, run, error } = useAction()
  const [probe, setProbe] = useState(null)
  const read = useCallback(signal => developer(session.key, 'receiver', {}, signal), [session.key])
  const result = usePolling(read, 3000)
  const latest = result.data?.events[0]
  function submit(action, payload) {
    run(async signal => {
      const response = await developer(session.key, action, payload, signal)
      if (signal.aborted) return
      if (action === 'probe') setProbe(response)
      else toast.success(label + ' · ' + response.mode)
      result.refresh()
    })
  }

  return <section>
    <div className="bar"><h2>{label}</h2><button onClick={result.refresh}>Refresh</button></div>
    <small>Workspace {session.id.slice(0, 8)}</small>
    {result.error && <p role="alert">{result.error}</p>}
    {!result.data && !result.error && <p role="status">Connecting…</p>}
    {result.data && !result.error && <>
      <p>{result.data.address}</p>
      <p>Available · <b>{result.data.mode}</b></p>
      <div className="actions">{['success', 'failure', 'timeout'].map((mode, index) =>
        <button key={mode} disabled={busy} aria-pressed={result.data.mode === mode}
          onClick={() => submit('mode', { mode })}>{['Success · 200', 'Failure · 500', 'Timeout'][index]}</button>)}</div>
      <h3>Signature checks</h3>
      <small>Use success mode for acceptance and duplicate checks. Probes go directly to the local receiver and do not affect usage.</small>
      <div className="actions">{['valid', 'tampered', 'expired', 'duplicate'].map(kind =>
        <button key={kind} disabled={busy} onClick={() => submit('probe', { kind })}>{kind}</button>)}</div>
      {busy && <p role="status">Contacting receiver…</p>}
      {probe && <p>Probe {probe.eventId} · HTTP {probe.statuses.join(', ')}</p>}
      {error && <p role="alert">{error}</p>}
      <h3>Recent local receipts</h3>
      {latest ? <>
        <p>Latest · {new Date(latest.timestamp).toLocaleString()} · {latest.status}</p>
        <div className="receipt-log">{result.data.events.map((event, index) =>
          <details key={event.timestamp + '-' + (result.data.events.length - index)}>
            <summary>{new Date(event.timestamp).toLocaleTimeString()} · {event.mode} · {event.status} · {event.signatureValid ? 'Verified' : 'Verification failed'}{event.duplicate && ' · Duplicate'}</summary>
            {event.eventId && <CopyId value={event.eventId}/>}
            <Json value={event}/>
          </details>)}</div>
      </> : <p>No local receipts yet.</p>}
    </>}
  </section>
}

export default function WebhookReceiver() {
  const { sessions } = useWorkspace()
  return <>
    <h1>Webhook Receiver</h1>
    <p>Controls affect future attempts only. Dead letters stay queued for manual review.</p>
    <small>Last 100 receiver records per workspace, cleared on restart. Verification includes timestamp freshness. Rejected IDs are hidden until authenticated.</small>
    <div className="pair">{sessions.map(session =>
      <ReceiverCard key={session.id} session={session}/>
    )}</div>
  </>
}
