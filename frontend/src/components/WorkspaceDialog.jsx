import { useEffect, useRef, useState } from 'react'
import { CheckCircle, Copy, KeyRound, Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import { useWorkspace } from '../context/workspace'
import { useAction } from '../hooks/useAction'
import { usePolling } from '../hooks/useView'
import { createWorkspace, previewWorkspace, rotateKey } from '../api/workspaces'

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success('Copied to clipboard')
  } catch {
    toast.error('Clipboard unavailable. Select and copy the value manually.')
  }
}

function Credentials({ data, close, connect }) {
  const fields = {
    'Workspace name': data.name, 'Workspace ID': data.id, 'Customer API key': data.customerKey,
    'Provider API key': data.providerKey, 'Webhook signing secret': data.webhookSecret, 'Webhook URL': data.webhookUrl,
  }
  const entries = Object.entries(fields).filter(([, value]) => value)
  return <>
    <h2 id="dialog-title"><CheckCircle size={20}/> {connect ? 'Workspace created' : 'Key rotated'}</h2>
    <p className="credential-warning">Save these credentials securely. API keys are displayed only once and cannot be recovered later.</p>
    <dl>{entries.map(([label, value]) => <div key={label}>
      <dt>{label}</dt>
      <dd><code>{value}</code><button aria-label={'Copy ' + label} onClick={() => copy(value)}><Copy size={15}/> Copy</button></dd>
    </div>)}</dl>
    <div className="actions">
      {connect && <button className="primary" onClick={connect}>Connect Workspace</button>}
      {connect && <button onClick={() => copy(entries.map(([k, v]) => k + ': ' + v).join('\n'))}>Copy All Credentials</button>}
      <button onClick={close}>{connect ? 'Close' : 'Done'}</button>
    </div>
  </>
}

function CreationForm({ busy, submit, close }) {
  const { data, error, refresh } = usePolling(previewWorkspace, 0)
  return <>
    <h2 id="dialog-title"><Plus size={20}/> Create Workspace</h2>
    <form autoComplete="off" onSubmit={event => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      if (data) submit(signal => createWorkspace(form.get('name'), form.get('operator'), data, signal))
    }}>
      <label>Workspace Name<input required name="name" maxLength={100} pattern=".*\S.*" disabled={busy}/></label>
      <label>Webhook URL<input readOnly value={data?.webhookUrl || ''} placeholder="Preparing receiver URL…"/></label>
      {error && <div role="alert">{error} <button type="button" onClick={refresh}>Retry</button></div>}
      <label>Local operator key<input required type="password" name="operator" autoComplete="new-password" disabled={busy}/></label>
      <small>Use the private LOCAL_OPERATOR_KEY configured in backend/.env.</small>
      <div className="actions">
        <button className="primary" disabled={!data || busy}>{busy ? 'Creating…' : 'Create Workspace'}</button>
        <button disabled={busy} type="button" onClick={close}>Cancel</button>
      </div>
    </form>
  </>
}

export default function WorkspaceDialog({ kind = 'create', close }) {
  const ref = useRef(null)
  const { session, connect, update } = useWorkspace()
  const { busy, run, error } = useAction()
  const [data, setData] = useState(null)
  const creating = kind === 'create'
  const label = kind === 'customer' ? 'Customer' : 'Provider'
  useEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    return () => dialog.close()
  }, [])

  function submit(operation) {
    run(async signal => {
      const result = await operation(signal)
      if (signal.aborted) return
      if (!creating) update(kind === 'customer' ? { key: result.customerKey } : { providerKey: result.providerKey })
      setData(result)
      toast.success(creating ? 'Workspace created' : label + ' API key rotated')
    })
  }
  function openWorkspace() {
    connect({ id: data.id, label: data.name, key: data.customerKey, providerKey: data.providerKey })
  }
  return <dialog className="workspace-dialog" ref={ref} aria-labelledby="dialog-title"
    onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <button className="dismiss" aria-label="Close dialog" disabled={busy} onClick={close}><X size={18}/></button>
    {data ? <Credentials data={data} close={close} connect={creating ? openWorkspace : null}/> :
      creating ? <CreationForm busy={busy} submit={submit} close={close}/> :
      <>
        <h2 id="dialog-title"><KeyRound size={20}/> Rotate {label} API Key</h2>
        <p>Replace the {kind} key for <b>{session.label}</b> ({session.id})? The current key will stop working immediately. Update any other clients that use it.</p>
        <div className="actions">
          <button className="primary" disabled={busy} onClick={() => submit(signal => rotateKey(session, kind, signal))}>
            {busy ? 'Rotating…' : 'Confirm rotation'}
          </button>
          <button disabled={busy} onClick={close}>Cancel</button>
        </div>
      </>}
    {error && <p role="alert">{error}</p>}
  </dialog>
}
