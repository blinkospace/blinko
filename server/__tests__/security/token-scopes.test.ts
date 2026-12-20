import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import express from 'express';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { isScopeGranted } from '../../lib/permissions';
import type { Context } from '../../context';

const account = { id: 1, role: 'superadmin', name: 'owner' };
const ctx: Context = { ...account, id: '1', sub: '1', iat: 0, exp: 0 };
const row = (key: string, value: unknown, userId: number | null = null) => ({ key, config: { value }, userId });
const configRows = [
  row('theme', 'dark', 1), row('language', 'en'), row('isAllowRegister', false),
  row('twoFactorSecret', 'fixture', 1), row('tavilyApiKey', 'fixture', 1),
  row('s3AccessKeySecret', 'fixture'), row('oauth2Providers', [], 1),
];
let note: any;
const notes = {
  findMany: async ({ where }: any) => where.id?.in?.includes(note?.id) ? [note] : [],
  deleteMany: async () => { note = null; return { count: 1 }; },
  findFirst: async () => note,
  findUnique: async () => note,
  create: async ({ data }: any) => (note = { ...data, id: 17 }),
  update: async ({ data }: any) => (note = { ...note, ...data }),
  updateMany: async () => { note.isRecycle = true; return { count: 1 }; },
};
const db = {
  accounts: { findFirst: async () => account, findMany: async () => [] },
  config: {
    findMany: async ({ where }: { where?: { key: { in: string[] } } }) =>
      where ? configRows.filter(item => where.key.in.includes(item.key)) : configRows,
  },
  comments: { deleteMany: mock(), create: async ({ data }: any) => ({ ...data, id: 7 }) },
  notes, tag: { deleteMany: async () => ({ count: 0 }) }, tagsToNote: { deleteMany: mock(), findMany: async () => [] }, noteReference: { deleteMany: mock(), findMany: async () => [] },
  noteHistory: { deleteMany: mock(), findFirst: async () => null, create: async () => ({}) },
  $transaction: async (fn: any) => fn(db),
};
mock.module('../../prisma', () => ({ prisma: db }));
mock.module('../../../prisma/seed', () => ({ hashPassword: mock(), verifyPassword: mock() }));
mock.module('../../../prisma/seedData', () => ({ createSeed: mock() }));
mock.module('../../routerExpress/auth/config', () => ({ reinitializeOAuthStrategies: mock() }));
mock.module('../../aiServer', () => ({ AiService: {} }));
mock.module('../../lib/files', () => ({ FileService: {} }));
mock.module('../../aiServer/aiModelFactory', () => ({ AiModelFactory: { queryAndDeleteVectorById: mock() } }));
mock.module('../../jobs/aiScheduledTaskJob', () => ({
  AIScheduledTaskJob: {
    createTask: async (input: any) => ({ ...input, id: 5 }),
    getTasks: async (accountId: number) => { expect(accountId).toBe(1); return []; },
    deleteTask: async (_id: number, accountId: number) => { expect(accountId).toBe(1); },
  },
}));
mock.module('@tavily/core', () => ({
  tavily: () => ({ search: async () => ({ results: [] }), extract: async () => ({ results: [] }) }),
}));

const { router } = await import('../../middleware');
const { userRouter } = await import('../../routerTrpc/user');
const { noteRouter } = await import('../../routerTrpc/note');
const { configRouter } = await import('../../routerTrpc/config');
const { commentRouter } = await import('../../routerTrpc/comment');
const routes = router({ comments: commentRouter, users: userRouter, notes: noteRouter, config: configRouter });
mock.module('../../routerTrpc/_app', () => ({ userCaller: routes.createCaller }));
const { default: mcp } = await import('../../routerExpress/mcp');
const { generateApiToken, verifyToken } = await import('../../lib/helper');
const secret = process.env.JWT_SECRET;
let server: ReturnType<express.Express['listen']>;
let sseResponse: express.Response | undefined;
let url: URL;
let low: string;
let full: string;
beforeAll(async () => {
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  low = (await routes.createCaller(ctx).users.genLowPermToken()).token;
  full = await generateApiToken(account);
  const app = express();
  app.get('/sse', (_req, res, next) => { sseResponse = res; next(); });
  server = app.use(mcp).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture address');
  url = new URL('/mcp', 'http://127.0.0.1:' + address.port);
});
afterAll(() => {
  if (secret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = secret;
  server?.close();
  server?.closeAllConnections();
});

test('only public presentation settings reach an anonymous or scoped config caller', async () => {
  for (const context of [{} as Context, { ...ctx, permissions: [] }]) {
    const config = await routes.createCaller(context).config.list();
    expect(config).toEqual({ theme: 'dark', language: 'en', isAllowRegister: false });
  }
});

test('issued note token grants exact procedures and cannot administer the account', async () => {
  const scoped = await verifyToken(low, { allowScoped: true });
  expect(scoped?.permissions).toEqual(['notes.list', 'notes.detail', 'notes.upsert']);
  expect(await verifyToken(low)).toBeNull();
  const caller = routes.createCaller({ ...ctx, ...scoped });
  note = null;
  expect(await caller.notes.detail({ id: 17 })).toBeNull();
  await expect(caller.comments.create({ noteId: 17, content: 'fixture' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(caller.users.list()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(caller.users.genTokenByUserId({ userIds: [1] })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(caller.notes.deleteMany({ ids: [17] })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(caller.notes.trashMany({ ids: [17] })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(caller.notes.upsert({ id: 17, isRecycle: true })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(routes.createCaller({ ...ctx, permissions: ['users.list'] }).users.list()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(await routes.createCaller(ctx).users.list()).toEqual([]);
});

test('empty and malformed permissions grant nothing and scopes match exactly', async () => {
  for (const claim of [[], null, {}, 'notes.list', [null, 'notes.list'], ['notes.*'], ['list']]) {
    expect(isScopeGranted(claim, 'notes.list')).toBe(false);
    const caller = routes.createCaller({ ...ctx, permissions: claim } as Context);
    await expect(caller.notes.list({})).rejects.toMatchObject({ code: 'FORBIDDEN' });
  }
  expect(isScopeGranted(['notes.upsert'], 'notes.upsertEvil')).toBe(false);
});

for (const restricted of [true, false]) {
  test('MCP note operations and discovery for ' + (restricted ? 'scoped' : 'full') + ' tokens', async () => {
    const client = new Client({ name: 'scope-test', version: '1' });
    const transport = new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { Authorization: 'Bearer ' + (restricted ? low : full) } },
    });
    try {
      await client.connect(transport);
      const names = (await client.listTools()).tools.map(tool => tool.name).sort();
      const allowed = ['searchBlinko', 'upsertBlinko', 'updateBlinko'];
      const privileged = ['deleteBlinko', 'createComment', 'createScheduledTask', 'deleteScheduledTask', 'listScheduledTasks', 'webSearch', 'webExtra'];
      expect(names).toEqual((restricted ? allowed : [...allowed, ...privileged]).sort());
      const search = await client.callTool({ name: 'searchBlinko', arguments: {} });
      expect(search.structuredContent).toMatchObject({ success: true });
      await client.callTool({ name: 'upsertBlinko', arguments: { content: 'first' } });
      expect(note.content).toBe('first');
      const update = await client.callTool({ name: 'updateBlinko', arguments: { id: 17, content: 'second' } });
      expect(update.structuredContent).toMatchObject({ id: 17, content: 'second' });
      expect(note.content).toBe('second');
      if (restricted) {
        for (const name of ['deleteBlinko', 'createScheduledTask', 'deleteScheduledTask', 'listScheduledTasks']) {
          await expect(client.callTool({ name, arguments: { ids: [17] } })).rejects.toMatchObject({ code: -32602 });
        }
      } else {
        const call = async (name: string, args: Record<string, unknown>) =>
          (await client.callTool({ name, arguments: args })).structuredContent;
        expect(await call('createComment', { noteId: 17, content: 'comment' })).toMatchObject({ success: true });
        expect(await call('createScheduledTask', { name: 'test', schedule: '0 0 * * *', prompt: 'fixture' })).toMatchObject({ taskId: 5 });
        expect(await call('listScheduledTasks', {})).toMatchObject({ success: true });
        expect(await call('deleteScheduledTask', { taskId: 5 })).toMatchObject({ success: true });
        expect(await call('webSearch', { query: 'fixture' })).toEqual({ results: [] });
        expect(await call('webExtra', { urls: ['https://example.invalid'] })).toEqual({ results: [] });
        expect((await client.callTool({ name: 'deleteBlinko', arguments: { ids: [17] } })).isError).toBeFalsy();
      }
      expect(Boolean(note.isRecycle)).toBe(!restricted);
      if (!restricted) {
        const admin = routes.createCaller({ ...ctx, ...await verifyToken(full) });
        expect(await admin.notes.deleteMany({ ids: [17] })).toEqual({ ok: true });
        expect(note).toBeNull();
      }
    } finally {
      if (transport.sessionId) await transport.terminateSession();
      await client.close();
    }
  });
}

test('legacy SSE discovery and dispatch retain the same note-only scope', async () => {
  const client = new Client({ name: 'sse-scope-test', version: '1' });
  const headers = { Authorization: 'Bearer ' + low };
  const transport = new SSEClientTransport(new URL('/sse', url), {
    requestInit: { headers },
    eventSourceInit: {
      fetch: (input, init) => {
        const requestHeaders = new Headers(init?.headers);
        requestHeaders.set('Authorization', headers.Authorization);
        return fetch(input, { ...init, headers: requestHeaders });
      },
    },
  });
  try {
    await client.connect(transport);
    expect((await client.listTools()).tools.map(tool => tool.name).sort()).toEqual(['searchBlinko', 'updateBlinko', 'upsertBlinko']);
    await expect(client.callTool({ name: 'deleteBlinko', arguments: { ids: [17] } })).rejects.toMatchObject({ code: -32602 });
  } finally {
    await client.close();
    sseResponse?.end();
  }
});
