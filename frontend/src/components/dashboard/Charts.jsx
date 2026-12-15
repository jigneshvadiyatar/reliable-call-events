import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, PieChart, Pie } from 'recharts'
import { statuses } from '../../api/customer'

const colors = ['#94a3b8', '#2563eb', '#d97706', '#059669', '#dc2626']

function Trend({ activity, title, field, color }) {
  return <section><h2>{title}</h2><small>Last 7 days · UTC</small>
    <ResponsiveContainer width="100%" height={180} minWidth={0}>
      <BarChart data={activity} margin={{ top: 16, right: 4 }}>
        <XAxis dataKey="date" tickFormatter={value => value.slice(5)} tick={{ fontSize: 11 }}/>
        <YAxis width={42} allowDecimals={false} tick={{ fontSize: 11 }} />
        <Tooltip formatter={(_, __, item) => [item.payload[field], title]}/>
        <Bar dataKey={field + 'Value'} fill={color} radius={[4,4,0,0]} isAnimationActive={false}/>
      </BarChart>
    </ResponsiveContainer>
  </section>
}

export default function Charts({ activity, counts }) {
  const days = activity.map(day => ({ ...day, callsValue: day.calls,
    secondsValue: Number(BigInt(day.seconds) > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : day.seconds) }))
  const slices = statuses.map((state, i) => ({ name: state.replace('_', ' '), value: counts[state], fill: colors[i] }))
  return <div className="charts">
    <Trend title="Completed calls" activity={days} field="calls" color="#4f46e5"/>
    <Trend title="Usage in seconds" activity={days} field="seconds" color="#0d9488"/>
    <section><h2>Webhook status</h2><small>All deliveries</small>
      <div className="distribution">
        {slices.some(item => item.value) && <PieChart width={114} height={144}>
          <Pie data={slices} dataKey="value" innerRadius={35} outerRadius={54} isAnimationActive={false}/>
          <Tooltip/>
        </PieChart>}
        <div>{slices.map(item => <div key={item.name}><i style={{ background: item.fill }}/>{item.name.toLowerCase()} · {item.value}</div>)}</div>
      </div>
    </section>
  </div>
}
