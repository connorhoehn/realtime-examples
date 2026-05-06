// frontend/src/components/ingest/SourcesPage.tsx
//
// Table of ingest sources with status badges, sync-now button, and link to
// source detail page. Main management interface for source configurations.

import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';

interface IngestSource {
  sourceId: string;
  name: string;
  type: string;
  status: 'active' | 'paused' | 'error';
  lastSyncAt: string | null;
  createdAt: string;
}

export const SourcesPage: React.FC = () => {
  const [sources, setSources] = useState<IngestSource[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchSources();
  }, []);

  const fetchSources = async () => {
    try {
      const response = await fetch('/api/ingest/sources');
      const data = await response.json();
      setSources(data.sources || []);
    } catch (err) {
      console.error('Failed to fetch sources:', err);
    } finally {
      setLoading(false);
    }
  };

  const triggerSync = async (sourceId: string) => {
    try {
      await fetch(`/api/ingest/sources/${sourceId}/sync`, { method: 'POST' });
      alert('Sync triggered');
    } catch (err) {
      console.error('Failed to trigger sync:', err);
      alert('Failed to trigger sync');
    }
  };

  const getStatusBadge = (status: IngestSource['status']) => {
    const colors = {
      active: 'bg-green-100 text-green-800',
      paused: 'bg-yellow-100 text-yellow-800',
      error: 'bg-red-100 text-red-800',
    };
    return (
      <span className={`px-2 py-1 text-xs font-medium rounded ${colors[status]}`}>
        {status}
      </span>
    );
  };

  if (loading) {
    return <div className="container mx-auto p-6">Loading...</div>;
  }

  return (
    <div className="container mx-auto p-6">
      <div className="flex justify-between items-center mb-6">
        <div>
          <h1 className="text-3xl font-bold">Ingest Sources</h1>
          <p className="text-gray-600">Configure and manage data source integrations</p>
        </div>
        <Link
          to="/ingest/sources/new"
          className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700"
        >
          Add Source
        </Link>
      </div>

      {sources.length === 0 ? (
        <div className="bg-white rounded-lg shadow p-6 text-center">
          <p className="text-gray-500 mb-4">No sources configured yet</p>
          <Link
            to="/ingest/sources/new"
            className="inline-block px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700"
          >
            Add Your First Source
          </Link>
        </div>
      ) : (
        <div className="bg-white rounded-lg shadow overflow-hidden">
          <table className="min-w-full divide-y divide-gray-200">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                  Name
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                  Type
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                  Status
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                  Last Sync
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-gray-200">
              {sources.map((source) => (
                <tr key={source.sourceId}>
                  <td className="px-6 py-4">
                    <Link
                      to={`/ingest/sources/${source.sourceId}`}
                      className="text-blue-600 hover:underline font-medium"
                    >
                      {source.name}
                    </Link>
                  </td>
                  <td className="px-6 py-4 text-sm text-gray-500">{source.type}</td>
                  <td className="px-6 py-4">{getStatusBadge(source.status)}</td>
                  <td className="px-6 py-4 text-sm text-gray-500">
                    {source.lastSyncAt
                      ? new Date(source.lastSyncAt).toLocaleString()
                      : 'Never'}
                  </td>
                  <td className="px-6 py-4">
                    <button
                      onClick={() => triggerSync(source.sourceId)}
                      className="px-3 py-1 text-sm bg-blue-100 text-blue-700 rounded hover:bg-blue-200"
                      disabled={source.status !== 'active'}
                    >
                      Sync Now
                    </button>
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
