import { useCallback, useState } from 'react';

// Top-level sidebar panels are mutually exclusive — only one can be open at a
// time. Video call is intentionally NOT part of this state machine because it
// has docking semantics (stays visible in the global sidebar while another
// panel is active).
export type SidebarPanel = 'history' | 'myItems' | 'videoHistory' | 'chat';

interface UseSidebarPanelsOptions {
  initialPanel?: SidebarPanel | null;
}

export interface UseSidebarPanelsReturn {
  activePanel: SidebarPanel | null;
  showHistory: boolean;
  showMyItems: boolean;
  showVideoHistory: boolean;
  /**
   * The room's conversation, beside the page. Mutually exclusive with the
   * others for the same reason they are with each other: they all occupy the
   * one right-hand column, and two of them open at once means one is invisible
   * underneath the other.
   */
  showChat: boolean;
  toggleHistory: () => void;
  toggleMyItems: () => void;
  toggleVideoHistory: () => void;
  toggleChat: () => void;
  openPanel: (panel: SidebarPanel) => void;
  closePanel: () => void;
}

export function useSidebarPanels(
  options: UseSidebarPanelsOptions = {},
): UseSidebarPanelsReturn {
  const [activePanel, setActivePanel] = useState<SidebarPanel | null>(
    options.initialPanel ?? null,
  );

  const toggle = useCallback((panel: SidebarPanel) => {
    setActivePanel(current => (current === panel ? null : panel));
  }, []);

  const openPanel = useCallback((panel: SidebarPanel) => {
    setActivePanel(panel);
  }, []);

  const closePanel = useCallback(() => {
    setActivePanel(null);
  }, []);

  return {
    activePanel,
    showHistory: activePanel === 'history',
    showMyItems: activePanel === 'myItems',
    showVideoHistory: activePanel === 'videoHistory',
    showChat: activePanel === 'chat',
    toggleHistory: useCallback(() => toggle('history'), [toggle]),
    toggleMyItems: useCallback(() => toggle('myItems'), [toggle]),
    toggleVideoHistory: useCallback(() => toggle('videoHistory'), [toggle]),
    toggleChat: useCallback(() => toggle('chat'), [toggle]),
    openPanel,
    closePanel,
  };
}
