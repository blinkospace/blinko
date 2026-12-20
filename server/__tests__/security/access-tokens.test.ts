import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test';
import { once } from 'node:events';
import type { Socket } from 'node:net';
import express from 'express';
import { createExpressMiddleware } from '@trpc/server/adapters/express';
import { createOpenApiExpressMiddleware } from 'trpc-to-openapi';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { LibSQLVector } from '@mastra/libsql';
import { queryScopedVectors } from '../../aiServer/scopedVectorSearch';
import type { Context } from '../../context';

const owner: Context = { id: '1', sub: '1', name: 'owner', role: 'superadmin', exp: 0, iat: 0 };
const otherOwner = { ...owner, id: '2', sub: '2' };
const tokens = new Map<number, any>();
const tags = new Map<number, any>();
const notes = new Map<number, any>();
const noteFinds: { where: any; select?: any; include?: any }[] = [];
const privateComment = { id: 91, content: 'fixture comment', guestIP: '192.0.2.1', guestUA: 'fixture browser' };

const relations: { noteId: number; tagId: number }[] = [];
const clock = new Date();
const fixture = (id: number, content: string, accountId = 1) => ({
  id, accountId, content, type: 0, isArchived: false, isRecycle: false, isShare: false, isTop: false,
  isReviewed: false, sharePassword: 'private', metadata: null, createdAt: clock, updatedAt: clock,
  tags: [], attachments: [], internalShares: [], _count: { comments: 0, histories: 0 },
});
const findTokens = (where: any) => [...tokens.values()].filter(row =>
  (where.id === undefined || row.id === where.id) && (where.userId === undefined || row.userId === where.userId)
  && (where.revokedAt === undefined || row.revokedAt === where.revokedAt));
const selectToken = (row: any, select: any) => Object.fromEntries(Object.keys(select).map(key => [key, row[key]]));
const relationRows = (id: number) => relations.filter(row => row.noteId === id).map(row => ({ ...row, id: row.tagId, tag: tags.get(row.tagId) }));
const findNotes = (where: any) => [...notes.values()].filter(row =>
  (where.id === undefined || where.id === row.id || where.id?.in?.includes(row.id))
  && (where.accountId === undefined || where.accountId === row.accountId)
  && (where.isRecycle === undefined || where.isRecycle === row.isRecycle));
const db = {
  accessToken: {
    create: async ({ data, select }: any) => {
      const id = tokens.size + 1;
      const row = { id, ...data, enabled: true, createdAt: clock, updatedAt: clock, lastUsedAt: null, revokedAt: null,
        user: { name: 'owner', role: 'superadmin' } };
      tokens.set(id, row);
      return selectToken(row, select);
    },
    findUnique: async ({ where }: any) => [...tokens.values()].find(row => row.tokenHash === where.tokenHash) ?? null,
    findMany: async ({ where, select }: any) => findTokens(where).map(row => selectToken(row, select)),
    updateMany: async ({ where, data }: any) => {
      const rows = findTokens(where).filter(row => !where.AND || !row.lastUsedAt || row.lastUsedAt <= where.AND[1].OR[1].lastUsedAt.lte);
      rows.forEach(row => Object.assign(row, data));
      return { count: rows.length };
    },
    deleteMany: async ({ where }: any) => {
      const rows = findTokens(where);
      rows.forEach(row => tokens.delete(row.id));
      return { count: rows.length };
    },
  },
  config: {
    findMany: async ({ where }: any) => [
      { key: 'theme', config: { value: 'dark' } }, { key: 'tavilyApiKey', config: { value: 'private' } },
    ].filter(row => !where || where.key.in.includes(row.key)),
  },
  accounts: { findMany: async () => [] },
  tag: {
    findMany: async ({ where }: any) => [...tags.values()].filter(tag => tag.accountId === where.accountId),
    findFirst: async ({ where }: any) => [...tags.values()].find(tag => tag.name === where.name && tag.parent === where.parent && tag.accountId === where.accountId),
    create: async ({ data }: any) => {
      const id = tags.size + 1;
      const tag = { id, ...data, createdAt: clock, updatedAt: clock, sortOrder: 0, icon: '' };
      tags.set(id, tag);
      return tag;
    },
    deleteMany: async () => ({ count: 0 }),
  },
  notes: {
    findMany: async ({ where, skip = 0, take, select, include }: any) => {
      noteFinds.push({ where, select, include });
      return findNotes(where).slice(skip, take === undefined ? undefined : skip + take)
        .map(row => select ? { id: row.id, content: row.content, tags: relationRows(row.id) }
          : { ...row, tags: relationRows(row.id) });
    },
    findFirst: async ({ where }: any) => {
      const row = findNotes(where)[0];
      return row ? { ...row, tags: relationRows(row.id) } : null;
    },
    findUnique: async ({ where }: any) => notes.get(where.id) ?? null,
    create: async ({ data }: any) => {
      const row = { ...fixture(notes.size + 10, data.content), ...data };
      notes.set(row.id, row);
      return row;
    },
    update: async ({ where, data }: any) => {
      const row = notes.get(where.id);
      Object.assign(row, data);
      return row;
    },
    updateMany: async ({ where, data }: any) => {
      const rows = findNotes(where);
      rows.forEach(row => Object.assign(row, data));
      return { count: rows.length };
    },
    deleteMany: async ({ where }: any) => {
      const rows = findNotes(where);
      rows.forEach(row => notes.delete(row.id));
      return { count: rows.length };
    },
  },
  tagsToNote: {
    findFirst: async ({ where }: any) => relations.find(row => row.noteId === where.noteId && row.tagId === where.tag.id),
    findMany: async ({ where }: any) => where.noteId ? relationRows(where.noteId) : relations.filter(row => where.tagId.in.includes(row.tagId)),
    create: async ({ data }: any) => relations.push(data),
    deleteMany: async ({ where }: any) => {
      for (let i = relations.length - 1; i >= 0; i--) {
        const row = relations[i];
        if (row.noteId === where.noteId || (row.noteId === where.note?.id && where.tag?.id.in.includes(row.tagId))) relations.splice(i, 1);
      }
    },
  },
  noteHistory: { findFirst: async () => null, create: mock(), deleteMany: mock() },
  noteReference: { findMany: async () => [], deleteMany: mock() },
  comments: { create: async ({ data }: any) => ({ id: 1, ...data }), deleteMany: mock() },
  $transaction: async (fn: any) => fn(db),
};
mock.module('../../prisma', () => ({ prisma: db }));
mock.module('../../../prisma/seed', () => ({ hashPassword: mock(), verifyPassword: mock() }));
mock.module('../../../prisma/seedData', () => ({ createSeed: mock() }));
mock.module('../../routerExpress/auth/config', () => ({ reinitializeOAuthStrategies: mock() }));
mock.module('../../aiServer', () => ({ AiService: { enhanceQuery: async () => [...notes.values()] } }));
mock.module('../../aiServer/aiModelFactory', () => ({ AiModelFactory: { queryAndDeleteVectorById: mock() } }));
mock.module('../../lib/files', () => ({ FileService: {} }));
mock.module('../../jobs/aiScheduledTaskJob', () => ({ AIScheduledTaskJob: {} }));

const { accountTagPaths, findScopedNoteIds } = await import('../../lib/accessTokenNotes');
const { authenticateAccessToken, hashAccessToken, matchesTagScope } = await import('../../lib/accessTokens');
const { createContext } = await import('../../context');
mock.module('../../routerTrpc/_app', () => ({ userCaller: (ctx: Context) => routes.createCaller(ctx) }));
const { router } = await import('../../middleware');
const { accessTokenRouter } = await import('../../routerTrpc/accessToken');
const { noteRouter } = await import('../../routerTrpc/note');
const { tagRouter } = await import('../../routerTrpc/tag');
const { userRouter } = await import('../../routerTrpc/user');
const { configRouter } = await import('../../routerTrpc/config');
const { commentRouter } = await import('../../routerTrpc/comment');
const routes = router({ accessTokens: accessTokenRouter, notes: noteRouter, tags: tagRouter, users: userRouter, config: configRouter, comments: commentRouter });
const { default: mcp } = await import('../../routerExpress/mcp');
const { managedApiGate } = await import('../../routerExpress/accessTokenGate');

const admin = routes.createCaller(owner);
const authHeaders = (token: string) => ({ Authorization: 'Bearer ' + token });
type TokenInput = Parameters<typeof admin.accessTokens.create>[0];
const issue = (input: Partial<TokenInput> = {}) => admin.accessTokens.create({ name: 'fixture', ...input });
const asToken = async (token: string) => {
  const auth = await authenticateAccessToken(token);
  if (!auth) throw new Error('Fixture token did not authenticate');
  return routes.createCaller(auth);
};
const denies = async (result: Promise<unknown>) => {
  await expect(result).rejects.toMatchObject({ code: 'FORBIDDEN' });
};

let server: ReturnType<express.Express['listen']>;
let base: string;
const sockets = new Set<Socket>();
beforeAll(async () => {
  const app = express();
  app.use('/api', managedApiGate);
  app.use('/api/trpc', createExpressMiddleware({ router: routes, createContext: ({ req, res }) => createContext(req, res) }));
  const openApi = createOpenApiExpressMiddleware({ router: routes, createContext: ({ req, res }) => createContext(req, res) });
  app.use('/api', (req, res, next) => {
    void openApi(req as Parameters<typeof openApi>[0], res).catch(next);
  });
  app.use(mcp);
  server = app.listen(0, '127.0.0.1');
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture address');
  base = 'http://127.0.0.1:' + address.port;
});
afterAll(() => {
  server?.close();
  for (const socket of sockets) socket.destroy();
});
beforeEach(() => {
  tokens.clear();
  tags.clear();
  notes.clear();
  noteFinds.length = 0;
  relations.length = 0;
  notes.set(1, fixture(1, 'private'));
  notes.set(2, fixture(2, 'exact #Bot/天衍'));
  notes.set(3, fixture(3, 'wildcard #共享/记事'));
  notes.set(4, fixture(4, 'foreign #Bot/天衍', 2));
  notes.set(5, fixture(5, 'root #共享'));
  notes.set(6, fixture(6, 'relation only'));
  notes.set(7, { ...fixture(7, 'descendant #Bot/天衍/子标签'), references: [{ toNoteId: 1, toNote: { content: 'private' } }] });
  [[1, '共享', 0], [2, '存档', 1], [3, '无关', 0], [4, 'Bot', 0], [5, '天衍', 4], [6, '子标签', 5]]
    .forEach(([id, name, parent]) => tags.set(Number(id), { id, name, parent, accountId: 1, createdAt: clock, updatedAt: clock, sortOrder: 0, icon: '' }));
  relations.push({ noteId: 6, tagId: 2 }, { noteId: 7, tagId: 5 }, { noteId: 7, tagId: 6 });
});

test('creates a randomized credential, returns the secret once, and stores only a hash', async () => {
  const created = await issue();
  expect(created.token).toMatch(/^blk_[0-9a-f]{64}$/);
  expect(created.tokenPrefix).toBe(created.token.slice(0, 12));
  expect(created.actions).toEqual(['read', 'create', 'update']);
  expect(tokens.get(created.id).tokenHash).toBe(hashAccessToken(created.token));
  expect(JSON.stringify([...tokens.values()])).not.toContain(created.token);
  const [row] = await admin.accessTokens.list();
  expect(Object.keys(row)).not.toContain('token');
  expect(Object.keys(row)).not.toContain('tokenHash');
  expect((await issue()).token).not.toBe(created.token);
});

test('enforces owner isolation, disable, expiry, revocation and deletion', async () => {
  const created = await issue();
  expect(await routes.createCaller(otherOwner).accessTokens.list()).toEqual([]);
  await expect(routes.createCaller(otherOwner).accessTokens.delete({ id: created.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await admin.accessTokens.update({ id: created.id, enabled: false });
  expect(await authenticateAccessToken(created.token)).toBeNull();
  await admin.accessTokens.update({ id: created.id, enabled: true, expiresAt: new Date(0) });
  expect(await authenticateAccessToken(created.token)).toBeNull();
  await admin.accessTokens.update({ id: created.id, expiresAt: null });
  expect(await authenticateAccessToken(created.token)).not.toBeNull();
  await admin.accessTokens.revoke({ id: created.id });
  expect(await authenticateAccessToken(created.token)).toBeNull();
  await expect(admin.accessTokens.update({ id: created.id, enabled: true })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await admin.accessTokens.delete({ id: created.id });
  expect(await admin.accessTokens.list()).toEqual([]);
});

test('checks API and MCP transport channels and throttles usage updates', async () => {
  const apiToken = await issue({ channels: ['api'] });
  const mcpToken = await issue({ channels: ['mcp'] });
  const endpoint = base + '/api/v1/config/list';
  expect((await fetch(endpoint, { headers: authHeaders(mcpToken.token) })).status).toBe(403);
  expect((await fetch(base + '/api/trpc/config.list', { headers: authHeaders(mcpToken.token) })).status).toBe(403);
  const response = await fetch(endpoint, { headers: authHeaders(apiToken.token) });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ theme: 'dark' });
  const used = tokens.get(apiToken.id).lastUsedAt;
  expect(used).toBeInstanceOf(Date);
  expect((await fetch(endpoint + '?token=' + apiToken.token)).status).toBe(200);
  expect(tokens.get(apiToken.id).lastUsedAt).toBe(used);
  for (const path of ['/mcp', '/sse', '/messages?sessionId=unknown']) {
    expect((await fetch(base + path, { method: path.startsWith('/messages') ? 'POST' : 'GET', headers: authHeaders(apiToken.token) })).status).toBe(403);
  }
  expect((await fetch(endpoint, { headers: authHeaders('blk_' + '0'.repeat(64)) })).status).toBe(401);
});

test('filters plain and semantic results and blocks out-of-scope detail', async () => {
  const { token } = await issue({ readTags: ['#Bot/天衍', '#共享/*'] });
  const caller = await asToken(token);
  expect((await caller.notes.list({ size: 1, page: 2 })).map(note => note.id)).toEqual([3]);
  expect((await caller.notes.list({})).map(note => note.id)).toEqual([2, 3, 6]);
  expect((await caller.notes.list({ isUseAiQuery: true, searchText: 'query' })).map(note => note.id)).toEqual([2, 3]);
  notes.get(2).comments = [privateComment];
  const detail = await caller.notes.detail({ id: 2 });
  const [listed] = await caller.notes.list({ size: 1 });
  expect(detail?.sharePassword).toBe('');
  for (const note of [detail, listed]) {
    expect(note?.comments).toEqual([{ id: 91, content: 'fixture comment' }]);
  }
  expect((await admin.notes.list({ size: 2 }))[1].comments).toEqual([privateComment]);
  expect((await caller.tags.list()).map(tag => tag.id)).toEqual([2, 5]);
  for (const id of [1, 4, 5, 7]) await denies(caller.notes.detail({ id }));
  expect(matchesTagScope(['#共享'], ['#共享/*'])).toBe(false);
  expect(matchesTagScope(['#共享区/子类'], ['#共享/*'])).toBe(false);
  expect(matchesTagScope(['#共享//'], ['#共享/*'])).toBe(false);
  notes.set(7, { ...notes.get(7), content: 'relation only' });
  await denies(caller.notes.detail({ id: 7 }));
  const wildcard = await asToken((await issue({ readTags: ['#Bot/天衍/*'] })).token);
  expect((await wildcard.notes.detail({ id: 7 }))?.id).toBe(7);
});

test('hydrates only the scoped page after scanning lightweight candidates', async () => {
  for (let id = 100; id < 205; id++) notes.set(id, fixture(id, 'unscoped'));
  notes.set(205, fixture(205, '#Bot/\u5929\u884d'));
  const caller = await asToken((await issue({ readTags: ['#Bot/\u5929\u884d'] })).token);
  expect((await caller.notes.list({ page: 2, size: 1 })).map(note => note.id)).toEqual([205]);
  expect(noteFinds.slice(0, -1)).toHaveLength(2);
  for (const query of noteFinds.slice(0, -1)) {
    expect(query.select).toEqual({ id: true, content: true, tags: { select: { tagId: true } } });
    expect(query.include).toBeUndefined();
  }
  expect(noteFinds[noteFinds.length - 1].where.id.in).toEqual([205]);
  expect(noteFinds[noteFinds.length - 1].include.comments).toBeDefined();
});

test('scoped LibSQL search fills topK with distinct in-scope notes despite higher ranked decoys', async () => {
  const { prisma } = await import('../../prisma');
  const store = new LibSQLVector({ connectionUrl: ':memory:' });
  const client = store['turso'];
  try {
    await store.createIndex({ indexName: 'blinko', dimension: 2 });
    const vectors = [[1, 0], [1, 0], [0.9, 0.2], [0.85, 0.3], [0.7, 0.5]];
    const noteIds = [1, 4, 2, 2, 3];
    for (const [index, vector] of vectors.entries()) {
      // Keep fixture writes on the same in-memory connection as the queries.
      await client.execute({
        sql: 'INSERT INTO blinko (vector_id, embedding, metadata) VALUES (?, vector32(?), ?)',
        args: [String(index), JSON.stringify(vector), JSON.stringify({ id: noteIds[index] })],
      });
    }
    const ranked = await store.query({ indexName: 'blinko', queryVector: [1, 0], topK: 2 });
    expect(ranked.map(result => Number(result.metadata?.id)).sort()).toEqual([1, 4]);
    const scopes = ['#Bot/天衍', '#共享/*'];
    const ids = await findScopedNoteIds(prisma, { accountId: 1 }, [{ id: 'asc' }], scopes, await accountTagPaths(prisma, 1));
    const results = await queryScopedVectors(store, [1, 0], ids, 2, 0.4);
    expect(results.map(result => result.metadata?.id)).toEqual([2, 3]);
  } finally {
    client.close();
  }
});

test('applies create and update independently, rejecting out-of-scope and detached tags', async () => {
  const create = await asToken((await issue({ actions: ['create'], writeTags: ['#Bot/天衍'] })).token);
  await denies(create.notes.list({}));
  await denies(create.notes.upsert({}));
  await denies(create.notes.upsert({ content: '\x60\x60\x60\n#Bot/天衍\n\x60\x60\x60' }));
  await denies(create.notes.upsert({ id: 2, content: 'replacement #Bot/天衍' }));
  expect((await create.notes.upsert({ content: 'allowed #Bot/天衍' })).id).toBeDefined();
  const update = await asToken((await issue({ actions: ['update'], writeTags: ['#Bot/天衍'] })).token);
  await denies(update.notes.upsert({ content: 'new #Bot/天衍' }));
  await denies(update.notes.upsert({ id: 1, content: 'add a scope tag #Bot/天衍' }));
  await denies(update.notes.upsert({ id: 4, content: 'foreign #Bot/天衍' }));
  await denies(update.notes.upsert({ id: 2, content: 'remove scope' }));
  await denies(update.notes.upsert({ id: 2, isRecycle: true }));
  await denies(update.notes.upsert({ id: 2, isShare: true }));
  expect(await update.notes.upsert({ id: 2, content: 'updated #Bot/天衍' })).toEqual({ id: 2 });
  expect(notes.get(2).content).toBe('updated #Bot/天衍');
});

test('requires all deletion targets in scope and will not treat editing as deletion', async () => {
  const caller = await asToken((await issue({ actions: ['delete'], writeTags: ['#共享/*'] })).token);
  await denies(caller.notes.trashMany({ ids: [3, 1] }));
  await denies(caller.notes.deleteMany({ ids: [3, 1] }));
  await denies(caller.notes.upsert({ id: 3, isRecycle: true, content: 'edited #共享/记事' }));
  expect(notes.get(3).isRecycle).toBe(false);
  await caller.notes.upsert({ id: 3, isRecycle: true });
  expect(notes.get(3).isRecycle).toBe(true);
  await caller.notes.deleteMany({ ids: [3] });
  expect(notes.has(3)).toBe(false);
  expect(notes.has(1)).toBe(true);
});

test('requires create permission and write scope to comment', async () => {
  const caller = await asToken((await issue({ actions: ['create'], writeTags: ['#Bot/天衍'] })).token);
  await denies(caller.comments.create({ content: 'test', noteId: 1 }));
  expect(await caller.comments.create({ content: 'test', noteId: 2 })).toBe(true);
  const reader = await asToken((await issue({ actions: ['read'] })).token);
  await denies(reader.comments.create({ content: 'test', noteId: 2 }));
});

test('denies management, users, and configuration mutations even for the owner token', async () => {
  const { token, id } = await issue({ actions: ['read', 'create', 'update', 'delete'] });
  const caller = await asToken(token);
  await denies(caller.accessTokens.list());
  await denies(caller.accessTokens.create({ name: 'new' }));
  await denies(caller.accessTokens.update({ id, enabled: true }));
  await denies(caller.accessTokens.revoke({ id }));
  await denies(caller.accessTokens.delete({ id }));
  await denies(caller.users.list());
  await denies(caller.config.update({ key: 'theme', value: 'light' }));
  await denies(routes.createCaller({ ...owner, permissions: ['accessTokens.list'] }).accessTokens.list());
  expect(await caller.config.list()).toEqual({ theme: 'dark' });
  for (const route of ['accessTokens.list', 'users.list']) {
    expect((await fetch(base + '/api/trpc/' + route, { headers: authHeaders(token) })).status).toBe(403);
  }
});

test('MCP discovery and dispatch follow permission edits within an existing session', async () => {
  const access = await issue({ channels: ['mcp'], actions: ['read'], readTags: ['#Bot/天衍'], writeTags: ['#Bot/天衍'] });
  const client = new Client({ name: 'access-token-test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
    requestInit: { headers: authHeaders(access.token) },
  }));
  try {
    const tools = async () => (await client.listTools()).tools.map(tool => tool.name).sort();
    expect(await tools()).toEqual(['searchBlinko']);
    notes.get(2).comments = [privateComment];
    const read = await client.callTool({ name: 'searchBlinko', arguments: {} });
    expect((read.structuredContent as any).notes.map(note => note.id)).toEqual([2]);
    expect((read.structuredContent as any).notes[0].comments).toEqual([{ id: 91, content: 'fixture comment' }]);
    for (const name of ['createBlinko', 'updateBlinko', 'deleteBlinko']) {
      await expect(client.callTool({ name, arguments: {} })).rejects.toMatchObject({ code: -32602 });
    }
    await admin.accessTokens.update({ id: access.id, actions: ['create', 'update', 'delete'] });
    expect(await tools()).toEqual(['createBlinko', 'createComment', 'deleteBlinko', 'updateBlinko', 'upsertBlinko']);
    const create = await client.callTool({ name: 'createBlinko', arguments: { content: 'mcp #Bot/天衍' } });
    expect(create.isError).toBeFalsy();
    const update = await client.callTool({ name: 'updateBlinko', arguments: { id: 2, content: 'bad update' } });
    expect(update.isError).toBe(true);
    await admin.accessTokens.update({ id: access.id, actions: ['update'] });
    const authorizedUpdate = { id: 2, content: 'mcp #Bot/天衍' };
    const updated = await client.callTool({ name: 'updateBlinko', arguments: authorizedUpdate });
    expect(updated.isError).toBeFalsy();
    expect(notes.get(2).content).toBe(authorizedUpdate.content);
    const recycle = await client.callTool({
      name: 'updateBlinko', arguments: { ...authorizedUpdate, isRecycle: true },
    });
    expect(recycle.isError).toBe(true);
    expect(notes.get(2).isRecycle).toBe(false);
    await admin.accessTokens.update({ id: access.id, actions: [] });
    expect(await tools()).toEqual([]);
    await expect(client.callTool({ name: 'deleteBlinko', arguments: { ids: [2] } })).rejects.toMatchObject({ code: -32602 });
    await admin.accessTokens.revoke({ id: access.id });
    expect((await fetch(base + '/mcp', { headers: authHeaders(access.token) })).status).toBe(401);
  } finally {
    await client.close();
  }
});


test('custom secrets normalize, authenticate and never persist plaintext', async () => {
  const result = await issue({ customSecret: 'Custom_secret-12345678' });
  expect(result.token).toBe('blk_Custom_secret-12345678');
  const row = tokens.get(result.id);
  expect(row.tokenHash).not.toBe(result.token);
  expect(row.customSecret).toBeUndefined();
  expect(row.token).toBeUndefined();
  expect((await (await asToken(result.token)).tags.list()).length).toBeGreaterThan(0);
});
test('custom secret rejects weak, invalid and duplicate values', async () => {
  for (const customSecret of ['short', 'blk_short', 'spaces are forbidden', 'a'.repeat(257)]) {
    await expect(issue({ customSecret })).rejects.toBeDefined();
  }
  await issue({ customSecret: 'unique_secret_12345678' });
  await expect(issue({ customSecret: 'blk_unique_secret_12345678' })).rejects.toMatchObject({ code: 'CONFLICT' });
});
