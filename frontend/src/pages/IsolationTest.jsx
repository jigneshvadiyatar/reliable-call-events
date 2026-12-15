import { useCallback, useState } from 'react'
import { Link } from 'react-router-dom'
import { useWorkspace } from '../context/workspace'
import { useAction } from '../hooks/useAction'
import { usePolling } from '../hooks/useView'
import { get, request } from '../api/customer'
import { Json } from '../components/common/UI'

export default function IsolationTest() {
  const { session, sessions } = useWorkspace()
  const [source, setSource] = useState(session.id)
  const [target, setTarget] = useState(sessions.find(s => s.id !== session.id)?.id || session.id)
  const [type, setType] = useState('calls')
  const owner = sessions.find(item => item.id === target)
  const options = sessions.map(item => <option key={item.id} value={item.id}>{item.label} · {item.id.slice(0,8)}</option>)
  return <>
    <h1>Workspace Isolation Test</h1>
    <p>First confirm the resource with its owner. Then request the same UUID with the source credentials.</p>
    {sessions.length < 2 && <Link to="/connect">Connect another workspace →</Link>}
    <section className="form-grid">
      <label>Source workspace<select value={source} onChange={e => setSource(e.target.value)}>{options}
        <option value="invalid">Invalid credentials</option>
      </select></label>
      <label>Target workspace<select value={target} onChange={e => setTarget(e.target.value)}>{options}</select></label>
      <label>Resource type<select value={type} onChange={e => setType(e.target.value)}>
        <option value="calls">Call</option><option value="webhook-deliveries">Webhook delivery</option>
      </select></label>
    </section>
    {owner ? <Check key={source + target + type} type={type}
      owner={owner} source={sessions.find(s => s.id === source)}/> :
      <p role="alert">Select a connected target workspace to test access.</p>}
  </>
}

function Check({ owner, source, type }) {
  const [id, setId] = useState('')
  const [proof, setProof] = useState(null)
  const { busy, run, error } = useAction()
  const load = useCallback(signal => get('/' + type + '?limit=100', owner.key, signal), [type, owner.key])
  const result = usePolling(load, 0)
  const expected = !source ? 401 : owner.id === source.id ? 200 : 404
  function check(event) {
    event.preventDefault()
    setProof(null)
    run(async signal => {
      if (!/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)) throw new Error('Enter a resource UUID.')
      const path = '/' + type + '/' + id
      const authorized = await request(path, owner.key, signal)
      const actual = authorized.status === 200 && authorized.body.data.id === id.toLowerCase()
        ? await request(path, source?.key || 'intentionally-invalid', signal) : null
      if (!signal.aborted) setProof({ path, authorized, actual })
    })
  }
  function change(value) { setProof(null); setId(value.trim()) }

  return <section>
    <div className="bar"><h2>Target resource</h2><button onClick={result.refresh}>Refresh list</button></div>
    {result.error && <p role="alert">{result.error}</p>}
    {!result.data && !result.error && <p role="status">Loading resources…</p>}
    <form onSubmit={check}>
      {result.data?.data.length ? <label>Recent records (up to 100)
        <select disabled={busy} value={id} onChange={e => change(e.target.value)}>
          <option value="">Select a record</option>{result.data.data.map(row =>
            <option key={row.id} value={row.id}>{row.providerCallId || row.payload.callId} · {row.id}</option>)}
        </select></label> : result.data && <p>No resources yet. Generate a call in the target workspace first.</p>}
      <label>Resource UUID<input required value={id} disabled={busy} onChange={e => change(e.target.value)}/></label>
      <div><button className="primary" disabled={busy}>{busy ? 'Checking…' : 'Test access'}</button></div>
    </form>
    {error && <p role="alert">{error}</p>}
    {proof && <>
      <h3>GET /api{proof.path}</h3>
      <details><summary>{owner.label} · Owner verification · HTTP {proof.authorized.status}</summary><Json value={proof.authorized.body}/></details>
      {proof.actual ? <>
        <h3 className={proof.actual.status === expected ? 'positive' : 'negative'}>
          {source?.label || 'Invalid credentials'} · HTTP {proof.actual.status} · Expected {expected} · {proof.actual.status === expected ? 'Match' : 'Mismatch'}
        </h3><Json value={proof.actual.body}/>
      </> : <p role="alert">Ownership unverified. Source request skipped.</p>}
    </>}
  </section>
}
