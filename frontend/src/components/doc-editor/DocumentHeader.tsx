// Application layout and export adapter; document chrome is shared with assessment.
//
// `variant="actions"` is the header's right-hand cluster only, for
// EditorShell's `headActions` — the shell owns the title row there, and a
// sticky bar would be a second header inside it.
import { DocumentHeader as SharedDocumentHeader, type WorkspaceDocumentHeaderProps } from '@connorhoehn/ui-components/doc-editor';
import type { DocumentExportFormat } from './useDocumentActions';
export type { LifecycleErrorView } from '@connorhoehn/ui-components/doc-editor';
type Props = Omit<WorkspaceDocumentHeaderProps, 'onExport' | 'onPrint'> & {
  onExport: (format: DocumentExportFormat) => void;
};
export default function DocumentHeader({ onExport, className, variant = 'bar', ...props }: Props) {
  const classes = [variant === 'bar' ? 'sticky app-sticky-below-subnav' : '', className].filter(Boolean).join(' ');
  return <SharedDocumentHeader {...props} variant={variant} {...(classes ? { className: classes } : {})}
    onExport={onExport} onPrint={() => onExport('print')} />;
}
