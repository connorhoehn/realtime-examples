# Integration Tests

End-to-end tests that require live backend services. Unlike the regular E2E tests in `e2e/` (which run against a standalone frontend), these tests need:

## Prerequisites

1. **platform-api** running on `http://localhost:3001`
   ```bash
   cd ../platform-api
   npm run dev
   ```

2. **ANTHROPIC_API_KEY** set in platform-api environment
   ```bash
   # In platform-api/.env
   ANTHROPIC_API_KEY=sk-ant-...
   ```

3. **WebSocket gateway** running (for `VITE_PIPELINE_SOURCE=websocket` mode)
   ```bash
   # If using WebSocket bridge
   cd ..
   npm start
   ```

4. **Frontend dev server** on `http://localhost:5174`
   ```bash
   npm run dev
   ```

5. **VITE_DEV_BYPASS_AUTH=true** in `frontend/.env` (skips Cognito)

## Running

```bash
npm run test:integration
```

## Test Coverage

- `pipeline-llm-websocket.spec.ts`: Real LLM pipeline execution with streaming
  - Creates pipeline with LLM node
  - Publishes and triggers run
  - Asserts real Claude response (not fixture)
  - Validates token streaming via WebSocket
  - Checks cost calculation on stats page
  - Verifies health check banner does not appear
  - Tests cancel mid-stream functionality

- `typed-documents.spec.ts`: TypedDocuments server-side persistence (Phase 51)
  - Creates DocumentType via API with text/number/boolean fields
  - Navigates to TypedDocuments page and selects type
  - Fills auto-generated form and submits
  - Verifies document appears in list after submit
  - Refreshes page and verifies persistence survives reload
  - Queries API to confirm document exists in DDB
  - Tests validation: required field enforcement
  - Tests validation: number field min/max constraints

## Timeout Configuration

Integration tests use longer timeouts (120s test, 30s expect) to accommodate:
- Real LLM API calls (5-30s)
- Network I/O
- WebSocket connection establishment
- Token streaming completion

## Debugging

If tests fail:
1. Check platform-api logs for errors
2. Verify ANTHROPIC_API_KEY is valid
3. Ensure WebSocket gateway is running
4. Check frontend console for errors
5. Run with `DEBUG=pw:api npm run test:integration` for Playwright debug logs
