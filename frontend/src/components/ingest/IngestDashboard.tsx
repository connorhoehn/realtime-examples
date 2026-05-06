// frontend/src/components/ingest/IngestDashboard.tsx
//
// Overview dashboard for the ingest subsystem. Shows summary cards for active
// sources, items in queue, recent completions, and errors. Entry point for
// ingest management.

import React from 'react';
import { Link } from 'react-router-dom';

interface IngestStats {
  activeSources: number;
  itemsInQueue: number;
  recentCompletions: number;
  errors: number;
}

export const IngestDashboard: React.FC = () => {
  // Placeholder stats - would fetch from /api/ingest/stats in real implementation
  const stats: IngestStats = {
    activeSources: 0,
    itemsInQueue: 0,
    recentCompletions: 0,
    errors: 0,
  };

  return (
    <div className="container mx-auto p-6">
      <div className="mb-6">
        <h1 className="text-3xl font-bold">Ingest Dashboard</h1>
        <p className="text-gray-600">Manage data source ingestion and document materialization</p>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        <div className="bg-white rounded-lg shadow p-6">
          <div className="text-sm font-medium text-gray-600 mb-1">Active Sources</div>
          <div className="text-3xl font-bold text-blue-600">{stats.activeSources}</div>
          <Link to="/ingest/sources" className="text-sm text-blue-500 hover:underline">
            View sources →
          </Link>
        </div>

        <div className="bg-white rounded-lg shadow p-6">
          <div className="text-sm font-medium text-gray-600 mb-1">Items in Queue</div>
          <div className="text-3xl font-bold text-yellow-600">{stats.itemsInQueue}</div>
          <Link to="/ingest/items" className="text-sm text-blue-500 hover:underline">
            View items →
          </Link>
        </div>

        <div className="bg-white rounded-lg shadow p-6">
          <div className="text-sm font-medium text-gray-600 mb-1">Recent Completions</div>
          <div className="text-3xl font-bold text-green-600">{stats.recentCompletions}</div>
          <div className="text-sm text-gray-500">Last 24 hours</div>
        </div>

        <div className="bg-white rounded-lg shadow p-6">
          <div className="text-sm font-medium text-gray-600 mb-1">Errors</div>
          <div className="text-3xl font-bold text-red-600">{stats.errors}</div>
          <Link to="/ingest/items?status=failed" className="text-sm text-blue-500 hover:underline">
            View failed →
          </Link>
        </div>
      </div>

      {/* Quick Actions */}
      <div className="bg-white rounded-lg shadow p-6 mb-8">
        <h2 className="text-xl font-semibold mb-4">Quick Actions</h2>
        <div className="flex gap-4">
          <Link
            to="/ingest/sources/new"
            className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700"
          >
            Add Source
          </Link>
          <Link
            to="/ingest/monitor"
            className="px-4 py-2 bg-gray-200 text-gray-800 rounded hover:bg-gray-300"
          >
            Monitor Syncs
          </Link>
        </div>
      </div>

      {/* Recent Activity - Placeholder */}
      <div className="bg-white rounded-lg shadow p-6">
        <h2 className="text-xl font-semibold mb-4">Recent Activity</h2>
        <p className="text-gray-500">No recent activity</p>
      </div>
    </div>
  );
};
