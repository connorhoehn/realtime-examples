// frontend/src/components/AppMenu.tsx
//
// Hamburger app-level menu — moved verbatim out of AppLayout (Wave C3).
// Owns its own open/closed state; navigation + dev-tools toggle come in
// via props/hooks.
//
// TODO(ui-components): BLOCKED on a missing primitive in the pinned
// ui-components 2.33.0 (verified against dist/shared.d.ts + dist/index.d.ts
// at pin 71cafde, hub#1495). No generic Menu/Dropdown composite exists, and
// the two closest candidates cannot express this menu:
//   - <UserMenu> is hard-coupled to a signed-in user: requires
//     `user: { name, email, avatarUrl? }`, renders an Avatar trigger plus a
//     user-identity header inside the dropdown — wrong semantics for an
//     app-level hamburger menu.
//   - <InlinePopover> only supports `placement: 'bottom-start' | 'right'`.
//     This menu must right-align to a trigger sitting at the viewport's
//     right edge (the old `right: 0` behavior); with 'bottom-start' the
//     ~180px panel anchors at the trigger's LEFT edge and overflows the
//     viewport. (The gateway frontend has no Tailwind build of its own, so
//     an arbitrary `translate-x-[calc(-100%+32px)]` class would emit no CSS
//     either.)
// Either of these unblocks the migration:
//   a) add `placement: 'bottom-end'` to InlinePopover (anchor the panel's
//      top-RIGHT corner to the trigger's bottom-right), or
//   b) ship a generic `<DropdownMenu>` composite — UserMenu's dropdown
//      surface minus the identity coupling, e.g.:
//        DropdownMenuProps {
//          trigger: ReactNode;            // or aria-label + icon
//          align?: 'start' | 'end';       // 'end' needed here
//          sections: Array<{
//            label?: string;              // uppercase section heading
//            items: Array<{ icon?: ReactNode; label: string;
//                           active?: boolean; onSelect: () => void }>;
//          }>;
//        }
// Until then this hand-rolled dropdown (moved verbatim from AppLayout in
// Wave C3) stays in place rather than being re-hand-rolled differently.

import { useState } from 'react';
import { useNavigate, useLocation } from 'react-router';

export type AppView =
  | 'panels' | 'social' | 'dashboard' | 'doc-editor' | 'doc-types'
  | 'field-types' | 'pipelines' | 'ingest' | 'observability' | 'recordings';

export function AppMenu({
  activeView,
  showDevTools,
  onToggleDevTools,
}: {
  activeView: AppView;
  showDevTools: boolean;
  onToggleDevTools: () => void;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const [showAppMenu, setShowAppMenu] = useState(false);

  return (
    <div style={{ position: 'relative' }}>
      <button
        onClick={() => setShowAppMenu(v => !v)}
        style={{
          background: showAppMenu ? '#f1f5f9' : 'none',
          border: '1px solid #e2e8f0',
          borderRadius: 6,
          padding: '0.25rem 0.5rem',
          cursor: 'pointer',
          fontSize: '1rem',
          color: '#64748b',
          lineHeight: 1,
        }}
        title="Menu"
        aria-label="Open app menu"
      >
        ☰
      </button>
      {showAppMenu && (
        <div style={{
          position: 'absolute', top: 'calc(100% + 6px)', right: 0,
          background: '#fff', border: '1px solid #e2e8f0',
          borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.1)',
          zIndex: 100, minWidth: 180, overflow: 'hidden',
        }}>
          <div style={{ padding: '6px 12px', fontSize: 11, fontWeight: 600, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            Content
          </div>
          <button
            onClick={() => { navigate('/document-types'); setShowAppMenu(false); }}
            style={{
              display: 'block', width: '100%', textAlign: 'left',
              padding: '8px 14px', fontSize: 14, border: 'none',
              background: activeView === 'doc-types' ? '#f1f5f9' : 'transparent',
              color: activeView === 'doc-types' ? '#0f172a' : '#374151',
              fontWeight: activeView === 'doc-types' ? 600 : 400,
              cursor: 'pointer', fontFamily: 'inherit',
            }}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = activeView === 'doc-types' ? '#f1f5f9' : 'transparent'; }}
          >
            📋 Document Types
          </button>
          <button
            onClick={() => { navigate('/field-types'); setShowAppMenu(false); }}
            style={{
              display: 'block', width: '100%', textAlign: 'left',
              padding: '8px 14px', fontSize: 14, border: 'none',
              background: activeView === 'field-types' ? '#f1f5f9' : 'transparent',
              color: activeView === 'field-types' ? '#0f172a' : '#374151',
              fontWeight: activeView === 'field-types' ? 600 : 400,
              cursor: 'pointer', fontFamily: 'inherit',
            }}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = activeView === 'field-types' ? '#f1f5f9' : 'transparent'; }}
          >
            🧩 Data Types
          </button>
          <div style={{ borderTop: '1px solid #f1f5f9', margin: '4px 0' }} />
          <div style={{ padding: '6px 12px', fontSize: 11, fontWeight: 600, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            Automation
          </div>
          <button
            onClick={() => { navigate('/pipelines'); setShowAppMenu(false); }}
            style={{
              display: 'block', width: '100%', textAlign: 'left',
              padding: '8px 14px', fontSize: 14, border: 'none',
              background: activeView === 'pipelines' ? '#f1f5f9' : 'transparent',
              color: activeView === 'pipelines' ? '#0f172a' : '#374151',
              fontWeight: activeView === 'pipelines' ? 600 : 400,
              cursor: 'pointer', fontFamily: 'inherit',
            }}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = activeView === 'pipelines' ? '#f1f5f9' : 'transparent'; }}
          >
            🔀 Pipelines
          </button>
          <button
            onClick={() => { navigate('/observability'); setShowAppMenu(false); }}
            style={{
              display: 'block', width: '100%', textAlign: 'left',
              padding: '8px 14px', fontSize: 14, border: 'none',
              background: activeView === 'observability' ? '#f1f5f9' : 'transparent',
              color: activeView === 'observability' ? '#0f172a' : '#374151',
              fontWeight: activeView === 'observability' ? 600 : 400,
              cursor: 'pointer', fontFamily: 'inherit',
            }}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = activeView === 'observability' ? '#f1f5f9' : 'transparent'; }}
          >
            📡 Observability
          </button>
          <div style={{ borderTop: '1px solid #f1f5f9', margin: '4px 0' }} />
          <div style={{ padding: '6px 12px', fontSize: 11, fontWeight: 600, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            Analytics
          </div>
          <button
            onClick={() => { navigate('/dashboard'); setShowAppMenu(false); }}
            style={{
              display: 'block', width: '100%', textAlign: 'left',
              padding: '8px 14px', fontSize: 14, border: 'none',
              background: activeView === 'dashboard' ? '#f1f5f9' : 'transparent',
              color: activeView === 'dashboard' ? '#0f172a' : '#374151',
              fontWeight: activeView === 'dashboard' ? 600 : 400,
              cursor: 'pointer', fontFamily: 'inherit',
            }}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = activeView === 'dashboard' ? '#f1f5f9' : 'transparent'; }}
          >
            📊 Live Activity
          </button>
          <div style={{ borderTop: '1px solid #f1f5f9', margin: '4px 0' }} />
          <div style={{ padding: '6px 12px', fontSize: 11, fontWeight: 600, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            Developer
          </div>
          <button
            onClick={() => { onToggleDevTools(); setShowAppMenu(false); }}
            style={{
              display: 'block', width: '100%', textAlign: 'left',
              padding: '8px 14px', fontSize: 14, border: 'none',
              background: showDevTools ? '#f1f5f9' : 'transparent',
              color: showDevTools ? '#0f172a' : '#374151',
              fontWeight: showDevTools ? 600 : 400,
              cursor: 'pointer', fontFamily: 'inherit',
            }}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = showDevTools ? '#f1f5f9' : 'transparent'; }}
          >
            🔧 Dev Tools
          </button>
          <button
            onClick={() => { navigate('/chat-demo'); setShowAppMenu(false); }}
            style={{
              display: 'block', width: '100%', textAlign: 'left',
              padding: '8px 14px', fontSize: 14, border: 'none',
              background: location.pathname === '/chat-demo' ? '#f1f5f9' : 'transparent',
              color: location.pathname === '/chat-demo' ? '#0f172a' : '#374151',
              fontWeight: location.pathname === '/chat-demo' ? 600 : 400,
              cursor: 'pointer', fontFamily: 'inherit',
            }}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = location.pathname === '/chat-demo' ? '#f1f5f9' : 'transparent'; }}
          >
            💬 Chat Demo
          </button>
          <button
            onClick={() => { navigate('/capability-demo'); setShowAppMenu(false); }}
            style={{
              display: 'block', width: '100%', textAlign: 'left',
              padding: '8px 14px', fontSize: 14, border: 'none',
              background: location.pathname === '/capability-demo' ? '#f1f5f9' : 'transparent',
              color: location.pathname === '/capability-demo' ? '#0f172a' : '#374151',
              fontWeight: location.pathname === '/capability-demo' ? 600 : 400,
              cursor: 'pointer', fontFamily: 'inherit',
            }}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = location.pathname === '/capability-demo' ? '#f1f5f9' : 'transparent'; }}
          >
            🧩 Capability Demo
          </button>
          <button
            onClick={() => { navigate('/collab-demo'); setShowAppMenu(false); }}
            style={{
              display: 'block', width: '100%', textAlign: 'left',
              padding: '8px 14px', fontSize: 14, border: 'none',
              background: location.pathname === '/collab-demo' ? '#f1f5f9' : 'transparent',
              color: location.pathname === '/collab-demo' ? '#0f172a' : '#374151',
              fontWeight: location.pathname === '/collab-demo' ? 600 : 400,
              cursor: 'pointer', fontFamily: 'inherit',
            }}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = location.pathname === '/collab-demo' ? '#f1f5f9' : 'transparent'; }}
          >
            📝 Collab Doc Demo
          </button>
          <button
            onClick={() => { navigate('/pipeline-demo'); setShowAppMenu(false); }}
            style={{
              display: 'block', width: '100%', textAlign: 'left',
              padding: '8px 14px', fontSize: 14, border: 'none',
              background: location.pathname === '/pipeline-demo' ? '#f1f5f9' : 'transparent',
              color: location.pathname === '/pipeline-demo' ? '#0f172a' : '#374151',
              fontWeight: location.pathname === '/pipeline-demo' ? 600 : 400,
              cursor: 'pointer', fontFamily: 'inherit',
            }}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = location.pathname === '/pipeline-demo' ? '#f1f5f9' : 'transparent'; }}
          >
            🔁 Pipeline Demo
          </button>
          <button
            onClick={() => { navigate('/hangout-demo'); setShowAppMenu(false); }}
            style={{
              display: 'block', width: '100%', textAlign: 'left',
              padding: '8px 14px', fontSize: 14, border: 'none',
              background: location.pathname === '/hangout-demo' ? '#f1f5f9' : 'transparent',
              color: location.pathname === '/hangout-demo' ? '#0f172a' : '#374151',
              fontWeight: location.pathname === '/hangout-demo' ? 600 : 400,
              cursor: 'pointer', fontFamily: 'inherit',
            }}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = location.pathname === '/hangout-demo' ? '#f1f5f9' : 'transparent'; }}
          >
            📹 Hangout Demo
          </button>
          <button
            onClick={() => { navigate('/recordings'); setShowAppMenu(false); }}
            style={{
              display: 'block', width: '100%', textAlign: 'left',
              padding: '8px 14px', fontSize: 14, border: 'none',
              background: location.pathname.startsWith('/recordings') ? '#f1f5f9' : 'transparent',
              color: location.pathname.startsWith('/recordings') ? '#0f172a' : '#374151',
              fontWeight: location.pathname.startsWith('/recordings') ? 600 : 400,
              cursor: 'pointer', fontFamily: 'inherit',
            }}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = location.pathname.startsWith('/recordings') ? '#f1f5f9' : 'transparent'; }}
          >
            🎞️ Past Calls
          </button>
        </div>
      )}
    </div>
  );
}
