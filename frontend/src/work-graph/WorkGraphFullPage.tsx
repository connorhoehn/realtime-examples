import { useCallback, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { ChatSidePanelFrame, type ChatSidePanelApi, type ChatSidePanelRef } from '@connorhoehn/ui-components/social';
import { workGraphPanelRef, workGraphStateFromFullPage } from '../chat/workGraphPanel';
import { ActiveWorkGraphPanel } from './WorkGraphPanel';
import { WorkGraphWorkspaceProvider } from './workspace';
import './workGraphFullPage.css';
import { useIdentityContext } from '../contexts/IdentityContext';
import { workGraphCacheIdentity } from './cacheIdentity';

const INVALID_PANEL: ChatSidePanelRef = { kind: 'work-graph', id: '', params: {} };

/**
 * Direct-link host for the same authorized graph rendered beside chat.
 * ActiveWorkGraphPanel owns the authenticated snapshot/stream and action
 * exchange; this route only translates URL state and supplies page chrome.
 */
export function WorkGraphFullPage() {
  const identity = useIdentityContext();
  const { personId = '' } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const state = workGraphStateFromFullPage(personId, searchParams);
  const panel = state ? workGraphPanelRef(state) : { ...INVALID_PANEL, id: personId };
  const [title, setTitle] = useState('Active work');
  const updateTitle = useCallback((next: string | null) => setTitle(next ?? 'Active work'), []);
  const panelApi = useMemo<ChatSidePanelApi>(() => ({
    close: () => navigate('/social/chat'),
    setTitle: updateTitle,
  }), [navigate, updateTitle]);

  return (
    <WorkGraphWorkspaceProvider key={workGraphCacheIdentity(identity.userId, identity.idToken)}>
      <ChatSidePanelFrame
        title={title}
        onClose={panelApi.close}
        className="work-graph-page-frame h-full min-h-0"
        data-testid="work-graph-full-page"
      >
        <ActiveWorkGraphPanel panel={panel} api={panelApi} fullPage />
      </ChatSidePanelFrame>
    </WorkGraphWorkspaceProvider>
  );
}

export default WorkGraphFullPage;
