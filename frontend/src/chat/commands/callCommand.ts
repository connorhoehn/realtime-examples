// frontend/src/chat/commands/callCommand.ts
//
// `/call` — start this conversation's call. Audio by default; `/call video`
// asks for the camera. A room ignores the choice (the room's settings decide),
// which is `startCall`'s own rule, not this command's.

import type { ChatCommand } from '@connorhoehn/ui-components/social';
import type { AppChatCommandDeps } from './deps';

export function callCommand(deps: AppChatCommandDeps): ChatCommand {
  return {
    trigger: '/call',
    label: 'Start a call here',
    hint: 'audio by default; “/call video” for camera',
    description: 'Starts this conversation’s call — the room’s own call, or a call to the people in this DM.',
    scope: () => typeof deps.startCall === 'function' && (deps.canCall?.() ?? true),
    disabledHint: 'Nobody to call from here',
    async run(ctx) {
      if (!deps.startCall) throw new Error('Calls are not available here');
      const wantsVideo = /^(video|camera|cam)\b/i.test(ctx.argumentText.trim());
      deps.startCall(!wantsVideo);
      return { kind: 'none' };
    },
  };
}

export default callCommand;
