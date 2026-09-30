import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { useGatewayOptional } from '@connorhoehn/realtime-modules/client';
import { GatewayBridgeProvider } from '../GatewayBridgeContext';
import type { UseWebSocketReturn } from '../../hooks/useWebSocket';
import { uploadFailure } from '../../hooks/useChatAttachmentUpload';

// Every chat attachment failed with "Unable to send": the gateway issues a
// root-relative upload URL (/api/uploads/<id>), and useFileUpload resolves it
// against the context's `httpBase`. The bridge never set one, so `new URL()`
// threw "Invalid URL" before the PUT left the browser.
function wrapperFor(wsUrl: string | undefined) {
  return ({ children }: { children: ReactNode }) => (
    <GatewayBridgeProvider sendMessage={vi.fn()} onMessage={() => () => {}} ws={{} as UseWebSocketReturn} wsUrl={wsUrl} idToken="t">
      {children}
    </GatewayBridgeProvider>
  );
}

describe('GatewayBridgeProvider', () => {
  it('puts the gateway HTTP origin on the context so upload URLs resolve against it', () => {
    const { result } = renderHook(() => useGatewayOptional(), { wrapper: wrapperFor('ws://localhost:18080') });
    expect(result.current?.httpBase).toBe('http://localhost:18080');
    expect(new URL('/api/uploads/x', result.current!.httpBase!).href).toBe('http://localhost:18080/api/uploads/x');
    expect(result.current?.authToken).toBe('t');
  });

  it('has no base without a socket URL', () => {
    const { result } = renderHook(() => useGatewayOptional(), { wrapper: wrapperFor(undefined) });
    expect(result.current?.httpBase).toBeNull();
  });
});

describe('uploadFailure', () => {
  it('names the failure once, as a ComposerSendError the composer shows', () => {
    const err = uploadFailure('Upload failed: HTTP 500');
    expect(err.name).toBe('ComposerSendError');
    expect(err.message).toBe('Upload failed: HTTP 500');
    expect(uploadFailure("Failed to construct 'URL': Invalid URL").message).toBe("Upload failed: Failed to construct 'URL': Invalid URL");
    expect(uploadFailure(undefined).message).toBe('Upload failed: unknown error');
  });
});
