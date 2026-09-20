const http = require('node:http');
const { ListTablesCommand } = require('@aws-sdk/client-dynamodb');
const { createDynamoClient } = require('../src/utils/dynamo-client');

test('a connected store that never answers rejects within a bounded interval', async () => {
    const server = http.createServer(() => {});
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const prior = process.env.DYNAMODB_ENDPOINT;
    process.env.DYNAMODB_ENDPOINT = `http://127.0.0.1:${server.address().port}`;
    const client = createDynamoClient();
    try {
        await expect(client.send(new ListTablesCommand({}))).rejects.toMatchObject({ name: 'TimeoutError' });
    } finally {
        client.destroy();
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        if (prior === undefined) delete process.env.DYNAMODB_ENDPOINT;
        else process.env.DYNAMODB_ENDPOINT = prior;
    }
}, 9500);
