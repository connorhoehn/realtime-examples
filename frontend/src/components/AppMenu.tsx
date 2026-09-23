// frontend/src/components/AppMenu.tsx
//
// Hamburger app-level menu — moved out of AppLayout (Wave C3), migrated to
// the ui-components <DropdownMenu> composite (hub#1498, ui-components
// v2.35.0). Navigation + dev-tools toggle come in via props/hooks; the
// composite owns open/closed state, end-alignment, dismissal, and menu
// keyboard semantics.

import { useLocation } from 'react-router';
import { useNavigateWithIdentity } from '../utils/devIdentityLink';
import {
  DropdownMenu,
  type DropdownMenuSection,
  ChartIcon,
  ChatIcon,
  CodeIcon,
  DocumentIcon,
  EditIcon,
  MenuIcon,
  PuzzleIcon,
  RepeatIcon,
  VideoCallIcon,
} from '@connorhoehn/ui-components/shared';

export type AppView =
  | 'panels' | 'social' | 'dashboard' | 'doc-editor' | 'doc-types'
  | 'field-types' | 'pipelines' | 'recordings'
  | 'messages' | 'media';

export function AppMenu({
  activeView,
  showDevTools,
  onToggleDevTools,
}: {
  activeView: AppView;
  showDevTools: boolean;
  onToggleDevTools: () => void;
}) {
  const navigate = useNavigateWithIdentity();
  const location = useLocation();

  // What the TABS do not already offer.
  //
  // This menu used to repeat Document Types, Data Types, Pipelines and Past
  // Calls — all of which are now one click away in the header tabs or a section
  // sub-nav. Duplicating them buried the one destination with no other entry
  // point (Live Activity) among items the reader had already seen, so a second
  // route to a visible tab cost more than it bought.
  const sections: DropdownMenuSection[] = [
    {
      label: 'Analytics',
      items: [
        {
          icon: <ChartIcon />,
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
          icon: <CodeIcon />,
          label: 'Dev Tools',
          active: showDevTools,
          onSelect: onToggleDevTools,
        },
        {
          icon: <ChatIcon />,
          label: 'Chat Demo',
          active: location.pathname === '/chat-demo',
          onSelect: () => navigate('/chat-demo'),
        },
        {
          icon: <PuzzleIcon />,
          label: 'Capability Demo',
          active: location.pathname === '/capability-demo',
          onSelect: () => navigate('/capability-demo'),
        },
        {
          icon: <DocumentIcon />,
          label: 'Collab Doc Demo',
          active: location.pathname === '/collab-demo',
          onSelect: () => navigate('/collab-demo'),
        },
        {
          icon: <EditIcon />,
          label: 'Diagram Board',
          active: location.pathname.startsWith('/diagram'),
          onSelect: () => navigate('/diagram'),
        },
        {
          icon: <RepeatIcon />,
          label: 'Pipeline Demo',
          active: location.pathname === '/pipeline-demo',
          onSelect: () => navigate('/pipeline-demo'),
        },
        {
          icon: <VideoCallIcon />,
          label: 'Hangout Demo',
          active: location.pathname === '/hangout-demo',
          onSelect: () => navigate('/hangout-demo'),
        },
      ],
    },
  ];

  return (
    <DropdownMenu
      trigger={<MenuIcon size={18} />}
      triggerLabel="Open app menu"
      triggerTitle="Menu"
      align="end"
      sections={sections}
    />
  );
}
