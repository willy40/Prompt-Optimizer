import assert from 'node:assert/strict';
import { test } from 'node:test';
import { init, setup, success } from './fakeQuery';

const statuses = [
  {
    name: 'tiny',
    status: 'connected',
    scope: 'project',
    tools: [{ name: 'a' }, { name: 'b' }],
    serverInfo: { name: 'tiny', version: '1' },
    config: { type: 'stdio', command: 'node', args: ['--key=SECRET-arg-1234'], env: { TOKEN: 'SECRET-env-1234' } },
  },
  {
    name: 'remote',
    status: 'failed',
    error: 'bad header SECRET-hdr-1234 at http://x.test/?t=SECRET-url-1234 with SECRET-env-1234 SECRET-arg-1234',
    config: {
      type: 'http',
      url: 'http://x.test/?t=SECRET-url-1234',
      headers: { Authorization: 'Bearer SECRET-hdr-1234' },
    },
  },
];

test('MCP servers are listed without their configuration, on the connection that send uses', async () => {
  const { session, queries, begin } = setup();
  await session.getMcpServers();
  queries[0]!.mcpStatuses = statuses;
  const servers = await session.getMcpServers();
  assert.deepEqual(servers, [
    { name: 'tiny', status: 'connected', scope: 'project', toolCount: 2 },
    { name: 'remote', status: 'failed', error: 'bad header *** at *** with *** ***' },
  ]);
  assert.doesNotMatch(JSON.stringify(servers), /SECRET/);
  const { done, query } = await begin();
  query.emit(init(), success());
  await done;
  assert.equal(queries.length, 1);
});

test('toggle and reconnect reach the SDK, and failures do not quote the configuration', async () => {
  const { session, queries } = setup();
  await session.getMcpServers();
  const query = queries[0]!;
  query.mcpStatuses = statuses;
  await session.getMcpServers();
  await session.toggleMcpServer('tiny', false);
  await session.reconnectMcpServer('remote');
  assert.deepEqual(query.mcpCalls, [['toggle', 'tiny', false], ['reconnect', 'remote']]);
  query.mcpFailure = new Error('refused: SECRET-hdr-1234');
  await assert.rejects(session.reconnectMcpServer('remote'), { message: 'refused: ***' });
  await assert.rejects(session.toggleMcpServer('tiny', true), { message: 'refused: ***' });
});

test('MCP calls fail after dispose', async () => {
  const { session, queries } = setup();
  session.dispose();
  await assert.rejects(session.getMcpServers());
  assert.equal(queries.length, 0);
});
