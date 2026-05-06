// frontend/src/components/ingest/IngestItemsPage.tsx
//
// Filterable table of ingest items with real-time status updates via WebSocket.
// Shows retry/skip actions and links to resulting documents.

import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';

interface IngestItem {
  ingestId: string;
  sourceId: string;
  filePath: string;
  status: 'queued' | 'mapping' | 'materializing' | 'triggering' | 'done' | 'failed';
  mappedTypeId: string | null;
  documentId: string | null;
  error: string | null;
  createdAt: string;
}

export const IngestItemsPage: React.FC = () => {
  const [items, setItems] = useState<IngestItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [sourceFilter, setSourceFilter] = useState<string>('all');

  useEffect(() => {
    fetchItems();
    // TODO: Subscribe to ingest:progress WebSocket channel for live updates
  }, []);

  const fetchItems = async () => {
    try {
      const params = new URLSearchParams();
      if (sourceFilter !== 'all') params.append('sourceId', sourceFilter);
      if (statusFilter !== 'all') params.append('status', statusFilter);

      const response = await fetch(`/api/ingest/items?${params}`);
      const data = await response.json();
      setItems(data.items || []);
    } catch (err) {
      console.error('Failed to fetch items:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleRetry = async (ingestId: string) => {
    try {
      await fetch(`/api/ingest/items/${ingestId}/retry`, { method: 'POST' });
      alert('Item queued for retry');
      fetchItems();
    } catch (err) {
      console.error('Failed to retry item:', err);
      alert('Failed to retry item');
    }
  };

  const handleSkip = async (ingestId: string) => {
    if (!confirm('Skip this item permanently?')) return;
    try {
      await fetch(`/api/ingest/items/${ingestId}/skip`, { method: 'POST' });
      alert('Item skipped');
      fetchItems();
    } catch (err) {
      console.error('Failed to skip item:', err);
      alert('Failed to skip item');
    }
  };

  const getStatusBadge = (status: IngestItem['status']) => {
    const colors = {
      queued: 'bg-gray-100 text-gray-800',
      mapping: 'bg-blue-100 text-blue-800',
      materializing: 'bg-purple-100 text-purple-800',
      triggering: 'bg-yellow-100 text-yellow-800',
      done: 'bg-green-100 text-green-800',
      failed: 'bg-red-100 text-red-800',
    };
    return (
      <span className={`px-2 py-1 text-xs font-medium rounded ${colors[status]}`}>
        {status}
      </span>
    );
  };

  if (loading) return <div className="container mx-auto p-6">Loading...</div>;

  return (
    <div className="container mx-auto p-6">
      <div className="mb-6">
        <h1 className="text-3xl font-bold mb-2">Ingest Items</h1>
        <p className="text-gray-600">Track file processing status</p>
      </div>

      {/* Filters */}
      <div className="bg-white rounded-lg shadow p-4 mb-6 flex gap-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Status</label>
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setLoading(true);
              fetchItems();
            }}
            className="border border-gray-300 rounded px-3 py-2"
          >
            <option value="all">All</option>
            <option value="queued">Queued</option>
            <option value="mapping">Mapping</option>
            <option value="materializing">Materializing</option>
            <option value="done">Done</option>
            <option value="failed">Failed</option>
          </select>
        </div>
      </div>

      {/* Items Table */}
      {items.length === 0 ? (
        <div className="bg-white rounded-lg shadow p-6 text-center">
          <p className="text-gray-500">No items found</p>
        </div>
      ) : (
        <div className="bg-white rounded-lg shadow overflow-hidden">
          <table className="min-w-full divide-y divide-gray-200">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                  File Path
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                  Status
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                  Type
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                  Document
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-gray-200">
              {items.map((item) => (
                <tr key={item.ingestId}>
                  <td className="px-6 py-4 text-sm text-gray-900">{item.filePath}</td>
                  <td className="px-6 py-4">{getStatusBadge(item.status)}</td>
                  <td className="px-6 py-4 text-sm text-gray-500">
                    {item.mappedTypeId || '-'}
                  </td>
                  <td className="px-6 py-4 text-sm">
                    {item.documentId ? (
                      <Link
                        to={`/documents/${item.documentId}`}
                        className="text-blue-600 hover:underline"
                      >
                        View
                      </Link>
                    ) : (
                      '-'
                    )}
                  </td>
                  <td className="px-6 py-4 text-sm">
                    {item.status === 'failed' && (
                      <div className="flex gap-2">
                        <button
                          onClick={() => handleRetry(item.ingestId)}
                          className="px-2 py-1 bg-blue-100 text-blue-700 rounded text-xs hover:bg-blue-200"
                        >
                          Retry
                        </button>
                        <button
                          onClick={() => handleSkip(item.ingestId)}
                          className="px-2 py-1 bg-gray-100 text-gray-700 rounded text-xs hover:bg-gray-200"
                        >
                          Skip
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
