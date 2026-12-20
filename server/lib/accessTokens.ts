import { createHash, randomBytes } from 'node:crypto';
import { prisma } from '../prisma';

export const tokenChannels = ['api', 'mcp'] as const;
export const tokenActions = ['read', 'create', 'update', 'delete'] as const;
export type TokenAction = typeof tokenActions[number];
export type ManagedAccess = {
  id: number;
  channels: string[];
  actions: string[];
  readTags: string[];
  writeTags: string[];
};

const routes = {
  'notes.list': 'read',
  'notes.detail': 'read',
  'tags.list': 'read',
  'comments.create': 'create',
  'notes.trashMany': 'delete',
  'notes.deleteMany': 'delete',
};

const tools = new Map([
  ['searchBlinko', 'read'],
  ['createBlinko', 'create'],
  ['upsertBlinko', 'create'],
  ['createComment', 'create'],
  ['updateBlinko', 'update'],
  ['deleteBlinko', 'delete'],
]);

function managedPermissions(access: ManagedAccess) {
  const permissions = Object.entries(routes).filter(([, action]) => access.actions.includes(action)).map(([path]) => path);
  if (access.actions.some(action => action === 'create' || action === 'update' || action === 'delete')) {
    permissions.push('notes.upsert');
  }
  return permissions;
}

export function managedToolAllowed(access: ManagedAccess, name: string) {
  const action = tools.get(name);
  return action !== undefined && access.actions.includes(action);
}

const tagPathPattern = /^#[^/#*\s]+(?:\/[^/#*\s]+)*$/;

export function matchesTagScope(tags: readonly string[], scopes: readonly string[]) {
  return scopes.length === 0 || scopes.some(scope => tags.some(tag =>
    scope.endsWith('/*') ? tag.startsWith(scope.slice(0, -1)) && tagPathPattern.test(tag) : tag === scope,
  ));
}

export const isManagedToken = (token: string) => token.startsWith('blk_');
export const hashAccessToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function generateAccessToken() {
  const token = 'blk_' + randomBytes(32).toString('hex');
  return { token, tokenPrefix: token.slice(0, 12), tokenHash: hashAccessToken(token) };
}

export function managedCredential(req: { headers?: { authorization?: string }; query?: Record<string, unknown> }) {
  const header = req.headers?.authorization;
  if (header) {
    const token = /^Bearer (blk_.*)$/i.exec(header)?.[1];
    return token && isManagedToken(token) ? token : undefined;
  }
  const token = req.query?.token;
  return typeof token === 'string' && isManagedToken(token) ? token : undefined;
}

export async function authenticateAccessToken(token: string) {
  if (!/^blk_[A-Za-z0-9_-]{16,256}$/.test(token)) return null;
  const record = await prisma.accessToken.findUnique({
    where: { tokenHash: hashAccessToken(token) },
    include: { user: { select: { name: true, role: true } } },
  });
  const now = new Date();
  if (!record?.enabled || record.revokedAt || (record.expiresAt && record.expiresAt <= now)) return null;
  const { id, channels, actions, readTags, writeTags } = record;
  const managedAccess = { id, channels, actions, readTags, writeTags };
  const sub = String(record.userId);
  return {
    sub, id: sub, name: record.user.name, role: record.user.role,
    iat: Math.floor(record.createdAt.getTime() / 1000),
    exp: record.expiresAt ? Math.floor(record.expiresAt.getTime() / 1000) : 0,
    permissions: managedPermissions(managedAccess), managedAccess, previousUse: record.lastUsedAt,
  };
}

export async function recordAccessTokenUse(access: ManagedAccess, previousUse: Date | null) {
  const now = new Date();
  const cutoff = new Date(now.getTime() - 5 * 60_000);
  if (previousUse && previousUse > cutoff) return;
  await prisma.accessToken.updateMany({
    where: {
      id: access.id, enabled: true, revokedAt: null,
      AND: [
        { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        { OR: [{ lastUsedAt: null }, { lastUsedAt: { lte: cutoff } }] },
      ],
    },
    data: { lastUsedAt: now },
  }).catch(() => console.warn('Could not record access token use'));
}
