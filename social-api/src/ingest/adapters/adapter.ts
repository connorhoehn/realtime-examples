import { SourceAdapter, IngestSource } from '../types';
import { MockLocalAdapter } from './mock-local';
import { MockWebhookAdapter } from './mock-webhook';
import { MockDriveAdapter } from './mock-drive';
import { S3Adapter } from './s3';
import { GoogleDriveAdapter } from './google-drive';
import { JiraSourceAdapter } from './jira';

export function createAdapter(source: IngestSource): SourceAdapter {
  switch (source.type) {
    case 'local':
      return new MockLocalAdapter();
    case 'webhook':
      return new MockWebhookAdapter();
    case 's3':
      return new S3Adapter();
    case 'google-drive':
      return new GoogleDriveAdapter();
    case 'jira':
      return new JiraSourceAdapter();
    default:
      throw new Error(`Unsupported source type: ${source.type}`);
  }
}

export { SourceAdapter } from '../types';
export { MockLocalAdapter } from './mock-local';
export { MockWebhookAdapter } from './mock-webhook';
export { MockDriveAdapter, mockDriveAdapter } from './mock-drive';
export { S3Adapter } from './s3';
export { GoogleDriveAdapter } from './google-drive';
export { JiraSourceAdapter, JiraWriteBackDriver } from './jira';
