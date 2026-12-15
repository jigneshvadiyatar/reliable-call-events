import { lazy, Suspense, useState } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useNavigate } from 'react-router-dom'
import { Toaster, toast } from 'sonner'
import { WorkspaceContext } from './context/workspace'
import Layout from './components/layout/Layout'
import Connect from './pages/ConnectWorkspace'
import History from './pages/History'
import Settings from './pages/Settings'
import './console.css'
import './layout.css'

const Dashboard = lazy(() => import('./pages/Dashboard'))
const EventSimulator = import.meta.env.DEV && lazy(() => import('./pages/EventSimulator'))
const Receiver = import.meta.env.DEV && lazy(() => import('./pages/WebhookReceiver'))
const Isolation = import.meta.env.DEV && lazy(() => import('./pages/IsolationTest'))

function Portal() {
  const [sessions, setSessions] = useState([])
  const [active, setActive] = useState('')
  const session = sessions.find(item => item.id === active)
  const navigate = useNavigate()
  function select(id) {
    setActive(id)
    navigate(id ? '/' : '/connect', { replace: true })
  }
  function connect(next) {
    setSessions([...sessions.filter(item => item.id !== next.id), next])
    select(next.id)
    toast.success('Workspace connected')
  }
  function disconnect() {
    const remaining = sessions.filter(item => item.id !== active)
    setSessions(remaining)
    select(remaining[0]?.id)
    toast.success('Workspace disconnected')
  }
  function update(changes) {
    setSessions(old => old.map(item => item.id === active ? { ...item, ...changes } : item))
  }

  function localPage(Page) {
    return import.meta.env.DEV ? <Page /> :
      <section><h1>Local development only</h1><p>Simulation and test controls are disabled in production.</p></section>
  }

  return <WorkspaceContext.Provider value={{ session, sessions, select, connect, disconnect, update }}>
    <Routes>
      <Route path="/connect" element={<Connect />} />
      <Route element={session ? <Layout key={session.id} /> : <Navigate to="/connect" replace />}>
        <Route index element={<Dashboard />} />
        <Route path="calls/:id?" element={<History section="Calls" />} />
        <Route path="deliveries/:id?" element={<History section="Webhook Deliveries" />} />
        <Route path="dead-letters/:id?" element={<History section="Dead Letter Queue" />} />
        <Route path="settings" element={<Settings />} />
        <Route path="simulator" element={localPage(EventSimulator)} />
        <Route path="receiver" element={localPage(Receiver)} />
        <Route path="isolation" element={localPage(Isolation)} />
        <Route path="*" element={<h1>Page unavailable</h1>} />
      </Route>
    </Routes>
  </WorkspaceContext.Provider>
}

export default function Console() {
  return <BrowserRouter><Suspense fallback={<main role="status">Loading portal…</main>}><Portal /></Suspense>
    <Toaster richColors position="bottom-right" /></BrowserRouter>
}
