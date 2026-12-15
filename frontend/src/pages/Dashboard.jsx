import { Link } from 'react-router-dom'
import { useView } from '../hooks/useView'
import { View } from '../components/common/UI'
import Charts from '../components/dashboard/Charts'
import { Records } from '../components/Records'

const overview = { section: 'Overview' }

function Metrics({ usage, counts }) {
  const seconds = BigInt(usage.totalDurationSeconds)
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0)
  const cards = [
    ['Total calls', usage.totalCalls.toLocaleString()],
    ['Total usage', seconds.toLocaleString() + ' s', String(seconds / 3600n) + 'h ' + String(seconds / 60n % 60n) + 'm ' + String(seconds % 60n) + 's'],
    ['Delivered', counts.DELIVERED],
    ['Delivery success', total ? (100 * counts.DELIVERED / total).toFixed(1) + '%' : '—', 'Of all deliveries'],
    ['Pending', counts.PENDING], ['Processing', counts.PROCESSING], ['Retrying', counts.RETRYING], ['Dead letters', counts.DEAD_LETTER],
  ]
  return <div className="metrics">{cards.map(([name, value, note]) =>
    <section key={name}>{name}<strong>{value}</strong>{note && <small>{note}</small>}</section>)}</div>
}

export default function Dashboard() {
  const result = useView(overview)
  return <View title="Overview" result={result}>{data => <>
    <Metrics {...data}/>
    {data.usage.totalCalls ? <Charts {...data}/> : <section>No completed calls yet. Activity will appear here after ingestion.</section>}
    {['calls', 'deliveries'].map(section => <section key={section}>
      <div className="bar"><h2>Recent {section}</h2><Link to={'/' + section}>View all →</Link></div>
      <Records compact calls={section === 'calls'} rows={section === 'calls' ? data.calls : data.recent}/>
    </section>)}
  </>}</View>
}

