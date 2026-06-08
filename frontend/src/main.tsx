import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import './index.css'
import '@connorhoehn/ui-components/styles.css'
import { App } from './app/App'

// StrictMode is intentionally OFF. React's dev double-mount kept causing
// the realtime-modules `useWebSocket` hook to close its WS while still in
// CONNECTING state on every page load — the browser logs
// "WebSocket is closed before the connection is established" each time.
// The right fix is a readyState-aware close guard in realtime-modules
// (it currently calls ws.close() unconditionally), but until that lands
// the noise was permanent on every page load. Re-enable here once the
// library's WS lifecycle is StrictMode-safe.
createRoot(document.getElementById('root')!).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>,
)
