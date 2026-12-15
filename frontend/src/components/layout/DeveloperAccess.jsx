import { useCallback } from 'react'
import { developer } from '../../api/developer'
import { useWorkspace } from '../../context/workspace'
import { useAction } from '../../hooks/useAction'
import { usePolling } from '../../hooks/useView'

export default function DeveloperAccess() {
  const { session, update } = useWorkspace()
  const { busy, error, run } = useAction()
  const check = useCallback(signal => developer(session.key, 'available', {}, signal), [session.key])
  const { data } = usePolling(check, 0)
  if (session.tenant) return <span className="mode">Developer authorized</span>
  if (!data?.available) return null

  function authorize() {
    run(async signal => {
      const { tenant } = await developer(session.key, 'authorize', {}, signal)
      if (!signal.aborted) update({ tenant })
    })
  }
  return <>
    <button disabled={busy} onClick={authorize}>Enable developer tools</button>
    {error && <small role="alert">{error}</small>}
  </>
}
