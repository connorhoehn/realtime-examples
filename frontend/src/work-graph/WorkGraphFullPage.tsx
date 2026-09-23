import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import type { ChatSidePanelApi, ChatSidePanelRef } from '@connorhoehn/ui-components/social';
import { workGraphFullPageReturnPath, workGraphPanelRef, workGraphStateFromFullPage } from '../chat/workGraphPanel';
import { ActiveWorkGraphPanel } from './WorkGraphPanel';
import { WorkGraphWorkspaceProvider } from './workspace';
import './workGraphFullPage.css';
import { useIdentityContext } from '../contexts/IdentityContext';
import { channelFromConversationPath } from '../chat/conversationPath';
import { workGraphCacheIdentity } from './cacheIdentity';

const INVALID_PANEL: ChatSidePanelRef = { kind: 'work-graph', id: '', params: {} };

/**
 * Direct-link host for the same authorized graph rendered beside chat.
 * ActiveWorkGraphPanel owns the authenticated snapshot/stream and action
 * exchange — and its header (`WorkActivityHeader`: title, view switch, close).
 * This route only translates URL state. It used to wrap the panel in a
 * `ChatSidePanelFrame` too, which drew a second "Your activity" title bar with a
 * second close button above the panel's own; the title now names the tab.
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
  useEffect(() => {
    const previous = document.title;
    document.title = title;
    return () => { document.title = previous; };
  }, [title]);
  // Close returns to the conversation the graph was opened beside, carried in
  // `?from=` and validated as an in-app Social path. Without it a pop-out was
  // a one-way trip: the viewer landed on a bare conversation list and had to
  // find their way back to the thread they were reading.
  const returnPath = workGraphFullPageReturnPath(searchParams);
  // A reference made here belongs to the conversation the page was opened
  // from, not to whichever thread the workspace last had selected.
  const referenceChannel = channelFromConversationPath(returnPath, identity.userId);
  const panelApi = useMemo<ChatSidePanelApi>(() => ({
    close: () => navigate(returnPath),
    setTitle: updateTitle,
  }), [navigate, returnPath, updateTitle]);

  return (
    <WorkGraphWorkspaceProvider key={workGraphCacheIdentity(identity.userId, identity.idToken)}>
      <main className="work-graph-page-frame h-full min-h-0" data-testid="work-graph-full-page">
        <ActiveWorkGraphPanel panel={panel} api={panelApi} fullPage referenceChannel={referenceChannel} />
      </main>
    </WorkGraphWorkspaceProvider>
  );
}

export default WorkGraphFullPage;
