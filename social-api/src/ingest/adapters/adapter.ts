import { SourceAdapter, IngestSource } from '../types';
import { MockLocalAdapter } from './mock-local';
import { MockWebhookAdapter } from './mock-webhook';
import { MockDriveAdapter } from './mock-drive';

export function createAdapter(source: IngestSource): SourceAdapter {
  switch (source.type) {
    case 'local':
      return new MockLocalAdapter();
    case 'webhook':
      return new MockWebhookAdapter();
    case 'google-drive':
      return new MockDriveAdapter();
    default:
      throw new Error(`Unsupported source type: ${source.type}`);
  }
}

export { SourceAdapter } from '../types';
export { MockLocalAdapter } from './mock-local';
export { MockWebhookAdapter } from './mock-webhook';
export { MockDriveAdapter, mockDriveAdapter } from './mock-drive';
