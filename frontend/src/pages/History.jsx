import { Plus } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom'
import { parsePage, statuses } from '../api/customer'
import { useView } from '../hooks/useView'
import { CallDetail, DeliveryDetail, Records } from '../components/Records'
import { Pagination, View } from '../components/common/UI'

export default function History({ section }) {
  const { id } = useParams()
  const [params, setParams] = useSearchParams()
  const [filter, setFilter] = useState('')
  const calls = section === 'Calls'
  const queue = section === 'Dead Letter Queue'
  const base = calls ? '/calls' : queue ? '/dead-letters' : '/deliveries'
  const rawStatus = params.get('status')
  const status = !calls && !queue && statuses.includes(rawStatus) ? String(rawStatus) : ''
  const page = parsePage(params.get('page'))
  const pageQuery = number => status ? { status, page: number } : { page: number }
  const view = useMemo(() => ({ id, section, status, page }), [id, section, status, page])
  const result = useView(view)
  if (!id) {
    const last = Math.max(1, result.data?.pagination.totalPages ?? page)
    const invalid = (params.has('page') && params.get('page') !== String(page)) ||
      params.getAll('page').length > 1 || (params.has('status') && !status)
    if (invalid || page > last) {
      const search = new URLSearchParams(pageQuery(Math.min(page, last)))
      return <Navigate replace to={base + '?' + search} />
    }
  }
  const title = id ? (calls ? 'Call details' : 'Delivery details') : section
  return <>
    {id && <Link to={base}>← {section}</Link>}
    <View title={title} result={result} action={import.meta.env.DEV && calls && !id &&
      <Link className="add-call" to="/simulator"><Plus size={16}/> Add Call</Link>}>{data => {
      if (id) return calls ? <CallDetail {...data}/> :
        <DeliveryDetail key={data.delivery.id} {...data} refresh={result.refresh} isFresh={result.isFresh}/>
      const rows = calls ? data.data.filter(row => [row.providerEventId, row.providerCallId]
        .some(value => value.toLowerCase().includes(filter.toLowerCase()))) : data.data
      return <section>
        <div className="bar">
          <h2>{data.pagination.total} {calls ? 'calls' : queue ? 'failed deliveries' : 'deliveries'}</h2>
          {calls && <label>Search provider IDs on this page<input type="search" value={filter} onChange={e => setFilter(e.target.value)}/></label>}
          {!calls && !queue && <label>Status <select value={status} onChange={e => setParams(e.target.value ? { status: e.target.value } : {})}>
            <option value="">All statuses</option>
            {statuses.map(state => <option key={state} value={state}>{state.replace('_', ' ')}</option>)}
          </select></label>}
        </div>
        {filter && !rows.length ? <p>No matches on this page.</p> : <Records rows={rows} calls={calls} base={base}/>}
        <Pagination pagination={data.pagination} change={page => setParams(pageQuery(page))}/>
      </section>
    }}</View>
  </>
}
