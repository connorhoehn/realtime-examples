// frontend/src/chat/commands/index.ts
//
// The app's slash-command vocabulary, one module per command. The page hands
// these to `<ChatCommandProvider>`; an embedding project nests its own
// provider to add commands beside them (see ui-components' CHAT_COMMANDS.md).
//
// `buildAppChatCommands` is meant to be called ONCE per page with deps whose
// volatile parts are read through functions — see deps.ts.

import type { ChatCommand } from '@connorhoehn/ui-components/social';
import type { AppChatCommandDeps } from './deps';
import { docCommand } from './docCommand';
import { openCommand } from './openCommand';
import { createCommand } from './createCommand';
import { shareCommand } from './shareCommand';
import { callCommand } from './callCommand';
import { transformCommand } from './transformCommand';
import { summarizeCommand } from './summarizeCommand';
import { diagramCommand } from './diagramCommand';
import { deckCommand } from './deckCommand';
import { agentCommand } from './agentCommand';

export type { AppChatCommandDeps, ChatCommandDocsDomain } from './deps';
export { openDocumentId } from './deps';
export { dispatchServerCommand, normalizeCard, triggerSlug } from './dispatch';
export { useServerChatCommands, serverChatCommands, serverChatCommand, fetchServerChatCommands, parseServerChatCommands } from './serverCommands';
export type { ServerChatCommandInfo, UseServerChatCommandsOptions } from './serverCommands';
export { docCommand, openCommand, createCommand, shareCommand, callCommand, transformCommand, summarizeCommand, diagramCommand, deckCommand, agentCommand };
export { parseAgentCommand, budgetLabel } from './agentCommand';
export type { ParsedAgentCommand } from './agentCommand';
export { parseDiagramText } from './diagramCommand';
export { parseDeckText, deckTitleFrom, recordingIdFor } from './deckCommand';
export type { DeckRecordingOption, ParsedDeckCommand } from './deckCommand';

/**
 * Every command the conversation page offers. Document commands are omitted
 * when the host ships chat without documents — a disabled row for a feature
 * the deployment does not have would be a promise, not a hint.
 */
export function buildAppChatCommands(deps: AppChatCommandDeps): ChatCommand[] {
  const commands: ChatCommand[] = [];
  if (deps.docsDomain) {
    commands.push(
      docCommand(deps),
      openCommand(deps),
      createCommand(deps),
      shareCommand(deps),
      transformCommand(deps),
      summarizeCommand(deps),
      diagramCommand(deps),
      deckCommand(deps),
    );
  }
  if (deps.startCall) commands.push(callCommand(deps));
  // Not gated on documents: an agent loop plans and runs in a cloud
  // workspace of its own, and needs nothing from this deployment's
  // documents domain to be worth offering.
  commands.push(agentCommand(deps));
  return commands;
}

export default buildAppChatCommands;
