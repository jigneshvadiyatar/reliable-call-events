import { useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { useWorkspace } from '../context/workspace'
import { useAction } from '../hooks/useAction'
import { Json } from '../components/common/UI'
import { generate, scenario } from '../utils/events'
import { simulate } from '../api/developer'

function Report({ report }) {
  const { responses, before, after, call, payload, error } = report
  const statuses = responses.filter(row => row.status).map(row => row.status)
  return <>
    <section>
      <h2>POST /api/webhooks/provider</h2>
      {statuses.length > 0 && <p>{[...new Set(statuses)].map(code => statuses.filter(s => s === code).length + ' × HTTP ' + code).join(' · ')}</p>}
      <details><summary>Submitted payload</summary><Json value={payload}/></details>
      {call && <p><Link to={'/calls/' + call.id}>Inspect call {call.id}</Link><br/>
        Ended {call.endedAt} · Received {call.createdAt}</p>}
      {error && <p role="alert">Comparison unavailable · {error}</p>}
      {after && <div className="scroll"><table><thead><tr><th>Metric</th><th>Before</th><th>After</th><th>Difference</th></tr></thead>
        <tbody>{Object.keys(before).map(metric => <tr key={metric}><td>{metric}</td><td>{before[metric]}</td>
          <td>{after[metric]}</td><td>{String(BigInt(after[metric]) - BigInt(before[metric]))}</td></tr>)}</tbody>
      </table></div>}
      <small>Totals include other activity in this workspace during the request.</small>
    </section>
    <section><h2>Provider responses</h2>
      {responses.map((row, index) => row.error ? <p role="alert" key={index}>{row.error}</p> :
        <details key={index} open={index === 0}>
          <summary>#{index + 1} · HTTP {row.status} · {row.ms} ms via local API · {row.body.message || (row.body.duplicate ? 'Duplicate' : 'New call')}</summary>
          <Json value={row.body}/>
        </details>)}
    </section>
  </>
}

export default function EventSimulator() {
  const { session, update } = useWorkspace()
  const { run, busy, error } = useAction()
  const [form, setForm] = useState(() => generate())
  const [count, setCount] = useState(5)
  const { previous, report } = session
  const fields = { eventId: 'Provider event ID', callId: 'Provider call ID', durationSeconds: 'Duration (seconds)',
    startedAt: 'Started at (ISO)', endedAt: 'Ended at (ISO)' }

  function send(action) {
    run(async signal => {
      const payload = scenario(action, form, previous)
      const result = await simulate(session, payload, action === 'concurrent' ? count : 1, signal)
      if (signal.aborted) return
      if (result.responses.every(row => row.error)) {
        update({ report: null })
        throw new Error(result.responses[0].error)
      }
      const accepted = result.responses.filter(item => [200, 201].includes(item.status)).length
      update({ report: result, ...(accepted ? { previous: payload } : {}) })
      if (accepted && action !== 'duplicate') setForm(generate())
      const total = result.responses.length
      if (!accepted) toast.error('No requests were accepted. Review the provider responses.')
      else if (accepted < total) toast.warning(accepted + ' of ' + total + ' requests accepted. Check the remaining responses.')
      else if (result.error) toast.warning('Requests accepted. Could not refresh workspace data.')
      else toast.success('Provider responses received')
    })
  }

  return <>
    <h1>Event Simulator</h1><p>Target <b>{session.label} · {session.id.slice(0, 8)}</b>. Switch workspaces in the header to change the target.</p>
    <section>
      <h2>Provider credential</h2>
      <form className="provider-key" autoComplete="off" onSubmit={event => {
        event.preventDefault()
        const providerKey = new FormData(event.currentTarget).get('providerKey').trim()
        if (!providerKey) return
        update({ providerKey })
        event.currentTarget.reset()
        toast.success('Provider key loaded for this tab')
      }}>
        <label>Provider API key<input type="password" name="providerKey" autoComplete="new-password" required
          disabled={busy} placeholder={session.providerKey ? 'Key loaded · enter to replace' : 'Use server configuration or enter a key'}/></label>
        <button disabled={busy}>Use key</button>
        {session.providerKey && <button type="button" disabled={busy} onClick={() => update({ providerKey: undefined })}>Clear key</button>}
      </form>
      <small>Keys entered here stay in this tab until disconnect or reload. The server verifies them when sending.</small>
    </section>
    <section>
      <div className="bar"><h2>call.completed</h2><div className="actions">
        <button disabled={busy} onClick={() => {
          const { eventId, callId } = generate()
          setForm({ ...form, eventId, callId })
        }}>New identifiers</button>
        <button disabled={busy} onClick={() => { setForm(generate()); setCount(5) }}>Reset form</button>
      </div></div>
      <form onSubmit={event => { event.preventDefault(); send('new') }}>
        <div className="form-grid">
          {Object.entries(fields).map(([field, label]) => <label key={field}>{label}
            <input disabled={busy} required maxLength={255} value={form[field]}
              type={field === 'durationSeconds' ? 'number' : 'text'}
              onChange={e => setForm({ ...form, [field]: field === 'durationSeconds' && e.target.value !== '' ? Number(e.target.value) : e.target.value })} />
          </label>)}
          <label>Concurrent copies<select value={count} disabled={busy} onChange={e => setCount(Number(e.target.value))}>
            {[2,3,4,5,6,7,8].map(n => <option key={n}>{n}</option>)}
          </select></label>
        </div>
        <details><summary>JSON preview · new event</summary><Json value={{ ...form, workspaceId: session.id }}/></details>
        <div className="actions">
          <button className="primary" disabled={busy}>Send new event</button>
          <button type="button" disabled={busy} onClick={() => send('concurrent')}>Send {count} concurrent copies</button>
          <button type="button" disabled={!previous || busy} onClick={() => send('duplicate')}>Resend exact duplicate</button>
          <button type="button" disabled={!previous || busy} onClick={() => send('late')}>Send late event</button>
          <button type="button" disabled={!previous || busy} onClick={() => send('conflict')}>Send conflict</button>
        </div>
        <small>Concurrency uses fresh IDs. Duplicate and conflict reuse the last accepted event. Late calls end a day earlier. Send a first event to enable these scenarios.</small>
      </form>
      {busy && <p role="status">Submitting and reading workspace totals…</p>}
      {error && <p role="alert">{error}</p>}
    </section>
    {!busy && report && <Report report={report}/>}
  </>
}
