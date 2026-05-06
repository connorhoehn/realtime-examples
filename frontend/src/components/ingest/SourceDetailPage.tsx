// frontend/src/components/ingest/SourceDetailPage.tsx
//
// Source configuration detail page: edit source settings, manage mapping rules,
// view sync history and stats.

import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';

interface IngestSource {
  sourceId: string;
  name: string;
  type: string;
  config: Record<string, unknown>;
  syncSchedule: string | null;
  mappingRules: Array<{
    ruleId: string;
    condition: { field: string; op: string; value: string };
    targetTypeId: string;
    fieldMapping: Record<string, string>;
    priority: number;
  }>;
  defaultPipelineId: string | null;
  status: string;
  lastSyncAt: string | null;
  lastSyncStats: any;
}

export const SourceDetailPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [source, setSource] = useState<IngestSource | null>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (id) {
      fetchSource(id);
    }
  }, [id]);

  const fetchSource = async (sourceId: string) => {
    try {
      const response = await fetch(`/api/ingest/sources/${sourceId}`);
      const data = await response.json();
      setSource(data);
    } catch (err) {
      console.error('Failed to fetch source:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async () => {
    if (!source) return;
    try {
      await fetch(`/api/ingest/sources/${source.sourceId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(source),
      });
      setEditing(false);
      alert('Source updated');
    } catch (err) {
      console.error('Failed to update source:', err);
      alert('Failed to update source');
    }
  };

  const handleDelete = async () => {
    if (!source || !confirm('Delete this source?')) return;
    try {
      await fetch(`/api/ingest/sources/${source.sourceId}`, { method: 'DELETE' });
      navigate('/ingest/sources');
    } catch (err) {
      console.error('Failed to delete source:', err);
      alert('Failed to delete source');
    }
  };

  if (loading) return <div className="container mx-auto p-6">Loading...</div>;
  if (!source) return <div className="container mx-auto p-6">Source not found</div>;

  return (
    <div className="container mx-auto p-6">
      <div className="flex justify-between items-center mb-6">
        <h1 className="text-3xl font-bold">{source.name}</h1>
        <div className="flex gap-2">
          {editing ? (
            <>
              <button
                onClick={handleSave}
                className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700"
              >
                Save
              </button>
              <button
                onClick={() => setEditing(false)}
                className="px-4 py-2 bg-gray-200 text-gray-800 rounded hover:bg-gray-300"
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              <button
                onClick={() => setEditing(true)}
                className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700"
              >
                Edit
              </button>
              <button
                onClick={handleDelete}
                className="px-4 py-2 bg-red-600 text-white rounded hover:bg-red-700"
              >
                Delete
              </button>
            </>
          )}
        </div>
      </div>

      {/* Configuration */}
      <div className="bg-white rounded-lg shadow p-6 mb-6">
        <h2 className="text-xl font-semibold mb-4">Configuration</h2>
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Name</label>
            {editing ? (
              <input
                type="text"
                value={source.name}
                onChange={(e) => setSource({ ...source, name: e.target.value })}
                className="w-full border border-gray-300 rounded px-3 py-2"
              />
            ) : (
              <div className="text-gray-900">{source.name}</div>
            )}
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Type</label>
            <div className="text-gray-900">{source.type}</div>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Sync Schedule</label>
            {editing ? (
              <input
                type="text"
                value={source.syncSchedule || ''}
                onChange={(e) => setSource({ ...source, syncSchedule: e.target.value || null })}
                placeholder="Cron expression (e.g., 0 * * * *)"
                className="w-full border border-gray-300 rounded px-3 py-2"
              />
            ) : (
              <div className="text-gray-900">{source.syncSchedule || 'Manual only'}</div>
            )}
          </div>
        </div>
      </div>

      {/* Mapping Rules */}
      <div className="bg-white rounded-lg shadow p-6 mb-6">
        <h2 className="text-xl font-semibold mb-4">Mapping Rules</h2>
        {source.mappingRules.length === 0 ? (
          <p className="text-gray-500">No mapping rules configured</p>
        ) : (
          <div className="space-y-2">
            {source.mappingRules.map((rule) => (
              <div key={rule.ruleId} className="border border-gray-200 rounded p-3">
                <div className="text-sm">
                  <span className="font-medium">If {rule.condition.field}</span>{' '}
                  <span className="text-gray-600">{rule.condition.op}</span>{' '}
                  <span className="font-mono">&quot;{rule.condition.value}&quot;</span>
                  {' → '}
                  <span className="font-medium">Type: {rule.targetTypeId}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Sync Stats */}
      <div className="bg-white rounded-lg shadow p-6">
        <h2 className="text-xl font-semibold mb-4">Sync History</h2>
        {source.lastSyncAt ? (
          <div className="space-y-2">
            <div>
              <span className="text-sm font-medium text-gray-600">Last Sync:</span>{' '}
              <span className="text-gray-900">
                {new Date(source.lastSyncAt).toLocaleString()}
              </span>
            </div>
            {source.lastSyncStats && (
              <div className="text-sm text-gray-600">
                {source.lastSyncStats.filesFound || 0} files found,{' '}
                {source.lastSyncStats.filesNew || 0} new,{' '}
                {source.lastSyncStats.errors || 0} errors
              </div>
            )}
          </div>
        ) : (
          <p className="text-gray-500">No sync history</p>
        )}
      </div>
    </div>
  );
};
