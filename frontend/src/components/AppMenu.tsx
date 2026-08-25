// frontend/src/components/AppMenu.tsx
//
// Hamburger app-level menu — moved out of AppLayout (Wave C3), migrated to
// the ui-components <DropdownMenu> composite (hub#1498, ui-components
// v2.35.0). Navigation + dev-tools toggle come in via props/hooks; the
// composite owns open/closed state, end-alignment, dismissal, and menu
// keyboard semantics.

import { useNavigate, useLocation } from 'react-router';
import {
  DropdownMenu,
  type DropdownMenuSection,
} from '@connorhoehn/ui-components/shared';

export type AppView =
  | 'panels' | 'social' | 'dashboard' | 'doc-editor' | 'doc-types'
  | 'field-types' | 'pipelines' | 'ingest' | 'observability' | 'recordings'
  | 'messages';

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

  const sections: DropdownMenuSection[] = [
    {
      label: 'Content',
      items: [
        {
          icon: '📋',
          label: 'Document Types',
          active: activeView === 'doc-types',
          onSelect: () => navigate('/document-types'),
        },
        {
          icon: '🧩',
          label: 'Data Types',
          active: activeView === 'field-types',
          onSelect: () => navigate('/field-types'),
        },
      ],
    },
    {
      label: 'Automation',
      items: [
        {
          icon: '🔀',
          label: 'Pipelines',
          active: activeView === 'pipelines',
          onSelect: () => navigate('/pipelines'),
        },
        {
          icon: '📡',
          label: 'Observability',
          active: activeView === 'observability',
          onSelect: () => navigate('/observability'),
        },
      ],
    },
    {
      label: 'Analytics',
      items: [
        {
          icon: '📊',
          label: 'Live Activity',
          active: activeView === 'dashboard',
          onSelect: () => navigate('/dashboard'),
        },
      ],
    },
    {
      label: 'Developer',
      items: [
        {
          icon: '🔧',
          label: 'Dev Tools',
          active: showDevTools,
          onSelect: onToggleDevTools,
        },
        {
          icon: '💬',
          label: 'Chat Demo',
          active: location.pathname === '/chat-demo',
          onSelect: () => navigate('/chat-demo'),
        },
        {
          icon: '🧩',
          label: 'Capability Demo',
          active: location.pathname === '/capability-demo',
          onSelect: () => navigate('/capability-demo'),
        },
        {
          icon: '📝',
          label: 'Collab Doc Demo',
          active: location.pathname === '/collab-demo',
          onSelect: () => navigate('/collab-demo'),
        },
        {
          icon: '🔁',
          label: 'Pipeline Demo',
          active: location.pathname === '/pipeline-demo',
          onSelect: () => navigate('/pipeline-demo'),
        },
        {
          icon: '📹',
          label: 'Hangout Demo',
          active: location.pathname === '/hangout-demo',
          onSelect: () => navigate('/hangout-demo'),
        },
        {
          icon: '🎞️',
          label: 'Past Calls',
          active: location.pathname.startsWith('/recordings'),
          onSelect: () => navigate('/recordings'),
        },
      ],
    },
  ];

  return (
    <DropdownMenu
      trigger="☰"
      triggerLabel="Open app menu"
      triggerTitle="Menu"
      align="end"
      sections={sections}
    />
  );
}
