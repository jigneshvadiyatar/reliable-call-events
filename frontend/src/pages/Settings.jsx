import { toast } from 'sonner'
import { useWorkspace } from '../context/workspace'
import { Fields, CopyId, View } from '../components/common/UI'
import { usePolling } from '../hooks/useView'
import { get } from '../api/customer'
import WorkspaceDialog from '../components/WorkspaceDialog'
import { useCallback, useState } from 'react'

export default function Settings() {
  const { session, update, disconnect } = useWorkspace()
  const [rotation, setRotation] = useState(null)
  const load = useCallback(signal => get('/workspaces/' + session.id, session.key, signal), [session.id, session.key])
  const result = usePolling(load, 15000)
  return <>
    <View title="Workspace Settings" result={result}>{({ data }) => <section>
      <Fields values={{
        'Workspace name': data.name,
        'Webhook destination': data.webhookUrl || 'Outside the approved local receiver',
        'Provider credential': session.providerKey ? 'Loaded in this tab' : data.providerReady ? 'Configured on server' : 'Key required for simulation',
        'Workspace ID': <CopyId value={session.id}/>, Connection: result.error ? 'Check connection' : 'Connected',
        'Customer key': '••••••••' }} />
      <form onSubmit={event => {
        event.preventDefault()
        update({ label: new FormData(event.currentTarget).get('label').trim() })
        toast.success('Local label saved')
      }}>
        <label>Display label in this tab<input required pattern=".*\S.*" name="label" maxLength={48} defaultValue={session.label}/></label>
        <div><button>Save label</button></div>
      </form>
    </section>}</View>
    <section>
      <h2>Credential Management</h2>
      <div className="actions key-actions">
        {import.meta.env.DEV && <>
          <button onClick={() => setRotation('customer')}>Rotate Customer API Key</button>
          <button onClick={() => setRotation('provider')}>Rotate Provider API Key</button>
        </>}
        <button onClick={disconnect}>Disconnect workspace</button>
      </div>
    </section>
    {import.meta.env.DEV && rotation && <WorkspaceDialog kind={rotation} close={() => setRotation(null)}/>}
  </>
}

