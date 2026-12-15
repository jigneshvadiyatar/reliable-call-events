import { lazy, useState, Suspense } from 'react'
import { NavLink, Link, Outlet, useLocation } from 'react-router-dom'
import { Activity, LayoutGrid, Phone, Webhook, Inbox, Settings, FlaskConical, Radio, ShieldCheck, Menu, Plus } from 'lucide-react'
import { useWorkspace } from '../../context/workspace'
import { usePolling } from '../../hooks/useView'

const Access = import.meta.env.DEV && lazy(() => import('./DeveloperAccess'))

const portal = [['/', 'Overview', LayoutGrid], ['/calls', 'Calls', Phone],
  ['/deliveries', 'Webhook Deliveries', Webhook], ['/dead-letters', 'Dead Letter Queue', Inbox],
  ['/settings', 'Workspace Settings', Settings]]
const tools = [['/simulator', 'Event Simulator', FlaskConical], ['/receiver', 'Webhook Receiver', Radio],
  ['/isolation', 'Isolation Test', ShieldCheck]]

async function health(signal) {
  const response = await fetch('/health', { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) })
  return response.ok && (await response.json()).success
}

export default function Layout() {
  const { sessions, session, select } = useWorkspace()
  const [expanded, setExpanded] = useState(false)
  const { pathname, search } = useLocation()
  const { data, error } = usePolling(health, 15000)
  const links = items => items.map(([url, label, Icon]) =>
    <NavLink key={url} to={url} end={url === '/'} onClick={() => setExpanded(false)}><Icon size={18}/>{label}</NavLink>)
  return <div className="shell">
    <aside>
      <div className="brand"><b><Activity size={21}/></b>Reliable Call Events
        <button className="hamburger" aria-expanded={expanded} aria-label="Toggle navigation"
          onClick={() => setExpanded(!expanded)}><Menu size={20}/></button></div>
      <nav className={expanded ? 'expanded' : ''}>
        <small>Customer portal</small>{links(portal)}
        {import.meta.env.DEV && session.tenant && <><small>Developer tools</small>{links(tools)}</>}
      </nav>
    </aside>
    <div className="content">
      <header>
        <div className="actions">
          <select aria-label="Active workspace" value={session.id} onChange={e => select(e.target.value)}>
            {sessions.map(item => <option key={item.id} value={item.id}>{item.label} · {item.id.slice(0,8)}</option>)}
          </select>
          <Link to="/connect"><Plus size={16}/> Add workspace</Link>
        </div>
        <div className="actions">{import.meta.env.DEV && <Suspense fallback={null}><Access/></Suspense>}
          <small>{error || data === false ? 'API unavailable' : data ? 'API online' : 'Checking API…'}</small></div>
      </header>
      <main key={pathname + search}>
        <Suspense fallback={<section role="status">Loading…</section>}><Outlet /></Suspense>
      </main>
    </div>
  </div>
}
