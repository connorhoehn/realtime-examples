import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { FileUploadMetadataRepository } from '../src/realtime-fanout/fileupload/FileUploadMetadataRepository';

const row = { uploadId: 'assessment|id', channel: 'doc:id', uploader: 'alice', filename: 'diagram.png', size: 42, status: 'pending' as const };
function fixture() {
  const send = jest.fn().mockResolvedValue({});
  return { send, repo: new FileUploadMetadataRepository({ send } as unknown as DynamoDBClient) };
}
it('expires abandoned uploads while retaining completed document assets', async () => {
  const { send, repo } = fixture();
  await repo.create(row);
  expect(send.mock.calls[0][0].input.Item.ttl.N).toBeDefined();
  await repo.create({ ...row, status: 'completed' });
  expect(send.mock.calls[1][0].input.Item.ttl).toBeUndefined();
});
it('removes expiry atomically when completing an existing upload', async () => {
  const { send, repo } = fixture();
  await repo.updateStatus(row.uploadId, 'completed', { size: 50 });
  const command = send.mock.calls[0][0].input;
  expect(command.UpdateExpression).toContain('REMOVE #ttl');
  expect(command.ExpressionAttributeNames['#ttl']).toBe('ttl');
  expect(command.ConditionExpression).toBe('attribute_exists(uploadId)');
});
it('repairs the TTL on a legacy completed image before serving it', async () => {
  const { send, repo } = fixture();
  send.mockResolvedValueOnce({ Item: { uploadId: { S: row.uploadId }, status: { S: 'completed' }, ttl: { N: '100' } } });
  expect((await repo.get(row.uploadId))?.status).toBe('completed');
  expect(send.mock.calls[1][0].input.UpdateExpression).toBe('REMOVE #ttl');
  expect(send.mock.calls[1][0].input.ConditionExpression).toContain('#status = :completed');
});
it('does not mutate metadata on ordinary reads', async () => {
  const { send, repo } = fixture();
  send.mockResolvedValueOnce({ Item: { uploadId: { S: row.uploadId }, status: { S: 'completed' } } });
  await repo.get(row.uploadId);
  expect(send).toHaveBeenCalledTimes(1);
});
