import { SourceAdapter, IngestSource } from '../types';
import { MockLocalAdapter } from './mock-local';
import { MockWebhookAdapter } from './mock-webhook';

export function createAdapter(source: IngestSource): SourceAdapter {
  switch (source.type) {
    case 'local':
      return new MockLocalAdapter();
    case 'webhook':
      return new MockWebhookAdapter();
    default:
      throw new Error(`Unsupported source type: ${source.type}`);
  }
}

export { SourceAdapter } from '../types';
export { MockLocalAdapter } from './mock-local';
export { MockWebhookAdapter } from './mock-webhook';
