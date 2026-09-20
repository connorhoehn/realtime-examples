# Scoped assessment document access

The gateway accepts short-lived Ed25519 document grants using WebSocket protocols
`document-grant-v1, <token>`. These are distinct from general Cognito credentials.
The BFF owns the private key; gateway and platform-api receive only the public key.

Configure `DOCUMENT_GRANT_ISSUER`, `DOCUMENT_GRANT_PUBLIC_KEY` (PEM),
`DOCUMENT_GRANT_KEY_ID`, `DOCUMENT_TENANT_ID`, `DOCUMENT_SESSION_EPOCH_URL`, and
`DOCUMENT_POLICY_SECRET`. The epoch endpoint receives authenticated POST requests
with `{sub,tenantId,sessionId}` and returns `{epoch:number|null}`. Verification
fails closed on timeout, error, expiry, tenant mismatch, or revoked session.
`DOCUMENT_GRANT_AUDIENCE` defaults to `realtime-documents`.

A document grant permits only the exact UUID and explicit operations. Reads,
comments, edits, management and initial seed are separate privileges. CRDT checks
run on each operation; outbound socket delivery also rechecks session validity
and filters global notifications to the granted document. Production Cognito-only
sessions do not receive document data or mutate document state. Development
fixtures remain available when the existing explicit development auth is enabled.

The seed-only BFF connection sends `crdt/seedDocument` with `channel`, `snapshot`
(base64 Yjs), `sourceRevision`, optional `title`, `type`, and `requestId`. The service
obtains existing ownership admission, serializes initial seeds, refuses a different
revision or pre-existing content, persists binary bytes, and conditionally creates
metadata. Its `crdt:seeded` receipt echoes the request and follows durable storage.
A signed optional `seedOwnerSub` identifies a source steward; absent that claim,
first opening a source page does not make the viewer its owner. Lifecycle ownership
remains a separate platform-api decision.

`crdt/update` optionally carries `updateId`. The matching `crdt:persisted` frame is
sent after the snapshot store commits; `crdt:persistence-error` retains client
pending bytes. The shared GatewayProvider batches edits, tracks pending/error/saved
state, and retries pending updates after reconnect. Initial `synced` never means
an edit has been durably saved. This is an in-memory client retry queue, not an
IndexedDB offline editor; closing a tab with unacknowledged edits still requires
an application warning or deliberate recovery UX.

File upload request/complete/cancel requires edit scope on its document. HTTP PUT
and GET use the same grant in the Authorization Bearer header. The stored upload
row must match the granted document; PUT also requires its original uploader.
Readers can reload an authorized image without maintaining a live socket. The
server injects FileUploadMetadataRepository (DynamoDB), rather than the library's
in-memory default, and uses the existing tenant-scoped filesystem blob store.
Persist FILEUPLOAD_BLOB_DIR across replacements (the CDK composition mounts EFS).

The existing single-writer/stop-before-start constraint still applies. Neither
seed serialization nor persistence receipts establish distributed storage fencing
or safe overlapping owners. No running containers or cloud resources are changed
by adding this contract.
