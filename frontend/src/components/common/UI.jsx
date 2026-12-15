import { maxPage } from '../../api/customer'
import { Copy, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Link } from 'react-router-dom'

export function CopyId({ value }) {
  return <button className="copy" title="Copy identifier" onClick={async () => {
    try { await navigator.clipboard.writeText(value); toast.success('Copied identifier') }
    catch { toast.error('Clipboard unavailable. Select and copy the ID.') }
  }}>{value}<Copy size={13} /></button>
}

export function Json({ value }) {
  return <pre>{JSON.stringify(value, null, 2)}</pre>
}

export function View({ title, result, children, action }) {
  const { updated, data, error, refresh } = result
  return <>
    <div className="bar"><h1>{title}</h1>
      <div className="actions">{action}
        {updated && <small>Updated {updated.toLocaleTimeString()}</small>}
        <button onClick={refresh}><RefreshCw size={15}/> Refresh</button>
      </div>
    </div>
    {error && <section role="alert">{data && 'Showing previous results. '}{error} <Link to="/connect">Reconnect</Link></section>}
    {data ? children(data) : !error && <section role="status" className="skeleton">Loading {title.toLowerCase()}…</section>}
  </>
}

export function Fields({ values }) {
  return <dl>{Object.entries(values).map(([name, value]) =>
    <div key={name}><dt>{name}</dt><dd>{value ?? '—'}</dd></div>
  )}</dl>
}

export function Pagination({ pagination: { page, totalPages }, change }) {
  return (totalPages > 1 || page > 1) && <footer>
    <button disabled={page <= 1} onClick={() => change(page - 1)}>Previous</button>
    Page {page} of {totalPages}
    <button disabled={page >= totalPages || page >= maxPage} onClick={() => change(page + 1)}>Next</button>
  </footer>
}
