import { useCallback, useEffect, useState } from 'react'
import { loadView } from '../api/customer'
import { useWorkspace } from '../context/workspace'

export function usePolling(load, period = 5000) {
  const [result, setResult] = useState({})
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision(value => value + 1), [])
  useEffect(() => {
    const controller = new AbortController()
    let timer
    async function read() {
      if (!document.hidden || !period) {
        try {
          const data = await load(controller.signal)
          if (controller.signal.aborted) return
          setResult({ data, revision, updated: new Date() })
        } catch (error) {
          if (controller.signal.aborted) return
          setResult(old => ({ ...(error.message.startsWith('401') ? {} : old), error: error.message }))
        }
      }
      if (period && !controller.signal.aborted) timer = setTimeout(read, period)
    }
    read()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [load, period, revision])
  // Only a successful read started after the latest refresh can enable mutations.
  return { ...result, refresh, isFresh: result.revision === revision && !result.error }
}

export function useView(view) {
  const { session } = useWorkspace()
  const load = useCallback(signal => loadView(session.key, view, signal), [session.key, view])
  return usePolling(load, view.section === 'Overview' ? 5000 : 2000)
}
