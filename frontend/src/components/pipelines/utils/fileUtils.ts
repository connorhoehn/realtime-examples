// frontend/src/components/pipelines/utils/fileUtils.ts
//
// File download utilities for exporting pipeline data.

/**
 * Download JSON data as a file with timestamped filename.
 * Creates a temporary anchor element, triggers download, then cleans up.
 *
 * @param filename Base filename (without timestamp or extension)
 * @param data JSON-serializable data
 */
export function downloadJSON(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  a.href = url;
  a.download = `${filename}-${ts}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
