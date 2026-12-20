import { createHash, randomBytes } from 'node:crypto';
import { prisma } from '../prisma';
import { z } from 'zod';

export const tokenChannels = ['api', 'mcp'] as const;
export const noteActions = ['read', 'create', 'update', 'delete'] as const;
export const extraActions = ['comment', 'upload', 'ai', 'share'] as const;
export const tokenActions = [...noteActions, ...extraActions] as const;
export type NoteAction = typeof noteActions[number];
export const scopeTag = z.string().trim().max(200).regex(/^#[^/#*\s,]+(?:\/[^/#*\s,]+)*(?:\/\*)?$/);
export const tagRulesSchema = z.array(z.object({
  tag: scopeTag,
  actions: z.array(z.enum(noteActions)).max(4).transform(actions => [...new Set(actions)]),
})).max(100).refine(rules => new Set(rules.map(rule => rule.tag)).size === rules.length);
export type TagRule = z.infer<typeof tagRulesSchema>[number];
export type TokenAction = typeof tokenActions[number];
export type ManagedAccess = {
  id: number;
  channels: string[];
  actions: string[];
  readTags: string[];
  writeTags: string[];
  tagRules?: TagRule[] | null;
};

const routes = {
  'notes.list': 'read',
  'notes.detail': 'read',
  'tags.list': 'read',
  'comments.create': 'comment',
  'notes.shareNote': 'share',
  'ai.completions': 'ai',
  'notes.trashMany': 'delete',
  'notes.deleteMany': 'delete',
};

const tools = new Map([
  ['searchBlinko', 'read'],
  ['createBlinko', 'create'],
  ['upsertBlinko', 'create'],
  ['createComment', 'comment'],
  ['updateBlinko', 'update'],
  ['deleteBlinko', 'delete'],
]);

export function tokenCan(access: ManagedAccess, action: string) {
  if (action === 'comment' && access.tagRules == null && access.actions.includes('create')) return true;
  if (access.tagRules?.length && noteActions.some(candidate => candidate === action)) {
    return access.tagRules.some(rule => rule.actions.some(candidate => candidate === action));
  }
  return access.actions.includes(action);
}

export function tokenNoteScopes(access: ManagedAccess, action: NoteAction): string[] {
  if (!access.tagRules?.length) return action === 'read' ? access.readTags : access.writeTags;
  return access.tagRules.filter(rule => rule.actions.includes(action)).map(rule => rule.tag);
}

function managedPermissions(access: ManagedAccess) {
  const permissions = Object.entries(routes).filter(([, action]) => tokenCan(access, action)).map(([path]) => path);
  if ((['create', 'update', 'delete'] as const).some(action => tokenCan(access, action))) {
    permissions.push('notes.upsert');
  }
  return permissions;
}

export function managedToolAllowed(access: ManagedAccess, name: string) {
  const action = tools.get(name);
  return action !== undefined && tokenCan(access, action);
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
  const rules = record.tagRules == null ? null : tagRulesSchema.safeParse(record.tagRules);
  if (rules && !rules.success) return null;
  const managedAccess = { id, channels, actions, readTags, writeTags, tagRules: rules?.data ?? null };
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
