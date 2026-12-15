import { toast } from 'sonner'
import { tenants, useWorkspace } from '../context/workspace'
import { Fields, CopyId, View } from '../components/common/UI'
import { usePolling } from '../hooks/useView'
import { get } from '../api/customer'
import { useCallback } from 'react'

export default function Settings() {
  const { session, update, disconnect } = useWorkspace()
  const load = useCallback(signal => get('/usage', session.key, signal), [session.key])
  const result = usePolling(load, 15000)
  return <>
    <View title="Workspace Settings" result={result}>{() => <section>
      <Fields values={{ 'Workspace ID': <CopyId value={session.id}/>, Connection: result.error ? 'Check connection' : 'Connected',
        'Customer key': '••••••••', Access: session.tenant ? 'Developer tools · ' + tenants[session.tenant] : 'Customer' }} />
      <form onSubmit={event => {
        event.preventDefault()
        update({ label: new FormData(event.currentTarget).get('label').trim() })
        toast.success('Local label saved')
      }}>
        <label>Display label in this tab<input required pattern=".*\S.*" name="label" maxLength={48} defaultValue={session.label}/></label>
        <div><button>Save label</button></div>
      </form>
    </section>}</View>
    <section><button onClick={disconnect}>Disconnect workspace</button></section>
  </>
}

