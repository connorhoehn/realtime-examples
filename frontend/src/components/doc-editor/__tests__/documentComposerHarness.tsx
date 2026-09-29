// The page's composer as DocumentEditorPage mounts it (its `PageComposer`):
// ui-components' ContextComposer with useDocumentComposer's props, the
// page's test ids and one draft per document. A suite that stubs
// ContextComposer sees exactly the props the page hands it.
import { ContextComposer, type ComposerContext } from '@connorhoehn/ui-components/social/rich-composer';
import { useDocumentComposer, type UseDocumentComposerOptions } from '../useDocumentComposer';

export function DocumentComposerHarness({ context, ...options }: UseDocumentComposerOptions & { context?: ComposerContext }) {
  const composer = useDocumentComposer(options);
  return (
    <ContextComposer
      context={context ?? { kind: options.surface === 'diagram' ? 'diagram' : 'document', id: options.documentId, title: options.documentTitle }}
      {...composer}
      draftKey={`document:${options.documentId}`}
      data-testid="page-composer-dock"
      composerTestId="page-composer"
    />
  );
}
