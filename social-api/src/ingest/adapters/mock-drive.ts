// social-api/src/ingest/adapters/mock-drive.ts
//
// Mock Google Drive-like adapter with nested folder structure, file metadata
// (tags, owners), and tag-based filtering. Simulates change notifications by
// allowing files to be modified between sync cycles.

import * as crypto from 'crypto';
import { SourceAdapter, SourceConfig, SyncCursor, FileDescriptor, FileContent } from '../types';

interface MockFile {
  path: string;
  name: string;
  content: string;
  mimeType: string;
  size: number;
  hash: string;
  lastModified: string;
  tags: string[];
  owner: string;
}

export class MockDriveAdapter implements SourceAdapter {
  private files: Map<string, MockFile> = new Map();

  constructor() {
    // Seed with sample files
    this.seedSampleFiles();
  }

  private seedSampleFiles(): void {
    this.addFile('/Documents/meeting-notes-2026-05.md', 'text/markdown', '# Meeting Notes\n\nAttendees: Alice, Bob\nDate: 2026-05-06\n\n## Topics\n- Project status\n- Q2 planning', ['meeting', 'notes'], 'alice@example.com');

    this.addFile('/Documents/stakeholder-registry.json', 'application/json', JSON.stringify({
      stakeholders: [
        { name: 'Alice', role: 'PM', contact: 'alice@example.com' },
        { name: 'Bob', role: 'Engineer', contact: 'bob@example.com' }
      ]
    }, null, 2), ['registry', 'stakeholders'], 'alice@example.com');

    this.addFile('/Projects/Q2/design-doc.md', 'text/markdown', '# Design Doc\n\n## Overview\nThis document describes...', ['design', 'q2'], 'bob@example.com');

    this.addFile('/Reviews/pending/code-review.md', 'text/markdown', '# Code Review\n\n## Changes\n- Added feature X\n- Fixed bug Y', ['needs-review', 'code'], 'bob@example.com');
  }

  private addFile(path: string, mimeType: string, content: string, tags: string[], owner: string): void {
    const hash = crypto.createHash('sha256').update(content).digest('hex');
    const name = path.split('/').pop() || path;

    this.files.set(path, {
      path,
      name,
      content,
      mimeType,
      size: Buffer.byteLength(content, 'utf-8'),
      hash,
      lastModified: new Date().toISOString(),
      tags,
      owner,
    });
  }

  /**
   * Simulate modifying a file (for testing change detection).
   * Updates content, hash, and lastModified timestamp.
   */
  modifyFile(path: string, newContent: string): void {
    const file = this.files.get(path);
    if (!file) {
      throw new Error(`File not found: ${path}`);
    }

    const hash = crypto.createHash('sha256').update(newContent).digest('hex');
    this.files.set(path, {
      ...file,
      content: newContent,
      hash,
      size: Buffer.byteLength(newContent, 'utf-8'),
      lastModified: new Date().toISOString(),
    });
  }

  /**
   * Simulate tagging a file (for testing tag-triggered workflows).
   */
  tagFile(path: string, tag: string): void {
    const file = this.files.get(path);
    if (!file) {
      throw new Error(`File not found: ${path}`);
    }

    if (!file.tags.includes(tag)) {
      this.files.set(path, {
        ...file,
        tags: [...file.tags, tag],
        lastModified: new Date().toISOString(),
      });
    }
  }

  async *list(config: SourceConfig, cursor: SyncCursor): AsyncGenerator<FileDescriptor> {
    const filterTag = config.filterTag as string | undefined;
    const folderPath = (config.folderPath as string | undefined) || '/';

    for (const file of this.files.values()) {
      // Filter by folder path
      if (!file.path.startsWith(folderPath)) {
        continue;
      }

      // Filter by tag if specified
      if (filterTag && !file.tags.includes(filterTag)) {
        continue;
      }

      // Filter by cursor (incremental sync)
      if (cursor.lastSyncAt) {
        const lastSync = new Date(cursor.lastSyncAt).getTime();
        const modified = new Date(file.lastModified).getTime();
        if (modified <= lastSync) {
          continue;
        }
      }

      yield {
        path: file.path,
        name: file.name,
        hash: file.hash,
        size: file.size,
        mimeType: file.mimeType,
        lastModified: file.lastModified,
        tags: file.tags,
        metadata: { owner: file.owner },
      };
    }
  }

  async fetch(_config: SourceConfig, file: FileDescriptor): Promise<FileContent> {
    const mockFile = this.files.get(file.path);
    if (!mockFile) {
      throw new Error(`File not found: ${file.path}`);
    }

    const data = Buffer.from(mockFile.content, 'utf-8');
    const encoding: 'utf-8' | 'binary' = mockFile.mimeType.startsWith('text/') || mockFile.mimeType === 'application/json' ? 'utf-8' : 'binary';

    const content: FileContent = { data, encoding };

    // Auto-parse JSON
    if (mockFile.mimeType === 'application/json') {
      content.parsed = JSON.parse(mockFile.content);
    }

    return content;
  }

  // Optional push() for bidirectional sync (Phase 3)
  async push?(config: SourceConfig, documentId: string, content: FileContent): Promise<void> {
    // Placeholder - Phase 3 implementation would write content back to files
    throw new Error('push() not yet implemented for MockDriveAdapter');
  }
}
