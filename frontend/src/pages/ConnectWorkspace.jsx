import { useState } from 'react'
import WorkspaceDialog from '../components/WorkspaceDialog'
import { Link } from 'react-router-dom'
import { Activity, Plus } from 'lucide-react'
import { useWorkspace } from '../context/workspace'
import { get } from '../api/customer'
import { useAction } from '../hooks/useAction'

export default function Connect() {
  const [creating, setCreating] = useState(false)
  const { session, connect } = useWorkspace()
  const { run, busy, error } = useAction()
  function submit(event) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    run(async signal => {
      const key = form.get('key').trim()
      if (!key) throw new Error('Enter a customer API key.')
      const { data } = await get('/usage', key, signal)
      if (!signal.aborted) connect({ id: data.workspaceId, key,
        label: form.get('label').trim() || 'Workspace' })
    })
  }
  return <main className="connect">
    <div className="brand"><b><Activity/></b> Reliable Call Events</div>
    <section>
      <h1>Connect a workspace</h1>
      <p>Inspect calls, usage and webhook deliveries. Connections last until you disconnect or reload this tab.</p>
      <form onSubmit={submit}>
        <label>Customer API key<input name="key" type="password" autoComplete="off" required /></label>
        <label>Workspace label (optional)<input name="label" maxLength={48}/></label>
        {error && <p role="alert">{error}</p>}
        <div className="actions"><button className="primary" disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button>
          {import.meta.env.DEV && <button type="button" disabled={busy} onClick={() => setCreating(true)}>
            <Plus size={16}/> Create Workspace
          </button>}
          {session && <Link to="/">Cancel</Link>}</div>
      </form>
    </section>
    {import.meta.env.DEV && creating && <WorkspaceDialog close={() => setCreating(false)}/>}
  </main>
}

