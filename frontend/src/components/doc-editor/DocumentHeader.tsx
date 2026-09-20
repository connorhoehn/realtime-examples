// Application layout and export adapter; document chrome is shared with assessment.
import { DocumentHeader as SharedDocumentHeader, type WorkspaceDocumentHeaderProps } from '@connorhoehn/ui-components/doc-editor';
import type { DocumentExportFormat } from './useDocumentActions';
export type { LifecycleErrorView } from '@connorhoehn/ui-components/doc-editor';
type Props = Omit<WorkspaceDocumentHeaderProps, 'onExport' | 'onPrint'> & {
  onExport: (format: DocumentExportFormat) => void;
};
export default function DocumentHeader({ onExport, className, ...props }: Props) {
  return <SharedDocumentHeader {...props} className={['sticky app-sticky-below-subnav', className].filter(Boolean).join(' ')}
    onExport={onExport} onPrint={() => onExport('print')} />;
}
