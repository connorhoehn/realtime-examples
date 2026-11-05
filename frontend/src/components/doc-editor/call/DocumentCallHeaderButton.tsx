// frontend/src/components/doc-editor/call/DocumentCallHeaderButton.tsx
//
// The document head's call action (SPEC §2.2 row 15, §2.7): `Call` with no
// call (opens the start drawer), `Call · N` with a green phone while you are
// in it (toggles the side panel), `Join · N` while one runs without you.
// Same 40px bordered shape as the head's Share button beside it.

import { Button, Inline } from '@connorhoehn/ui-components/shared';
import { PhoneIcon } from '@connorhoehn/ui-components/shared';
import { useDocumentCallOptional } from './documentCallContext';

export function DocumentCallHeaderButton() {
  const ctx = useDocumentCallOptional();
  if (!ctx) return null;
  const { header, surface } = ctx;
  const pressed = header.intent === 'start' ? surface.surface === 'start' : header.intent === 'toggle-panel' ? surface.surface === 'panel' : false;
  const title = header.intent === 'start' ? 'Start a call about this document' : header.intent === 'join' ? 'Join the call on this document' : 'Show the call';
  return (
    <Button
      size="md"
      variant={pressed ? 'secondary' : 'ghost'}
      className="h-10 bg-surface font-medium"
      onClick={ctx.onHeaderAction}
      title={title}
      aria-pressed={header.intent === 'join' ? undefined : pressed}
      data-testid="page-call-button"
    >
      <Inline as="span" gap="sm" wrap={false}>
        <PhoneIcon size={18} aria-hidden="true" className={header.live ? 'text-success-fg' : undefined} />
        {header.label}
      </Inline>
    </Button>
  );
}

export default DocumentCallHeaderButton;
