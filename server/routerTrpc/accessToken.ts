import { TRPCError } from '@trpc/server';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { authProcedure, demoAuthMiddleware, router, superAdminAuthMiddleware } from '../middleware';
import { tokenActions, tokenChannels, generateAccessToken, hashAccessToken, tagRulesSchema, scopeTag, noteActions, type TagRule } from '../lib/accessTokens';
import { prisma } from '../prisma';

const manage = authProcedure.use(superAdminAuthMiddleware);
const mutate = manage.use(demoAuthMiddleware);
const id = z.number().int().positive();
const scopes = z.array(scopeTag).max(100).transform(values => [...new Set(values)]);
const containsCapabilities = (actions?: string[]) =>
  actions?.some(action => !noteActions.some(noteAction => noteAction === action));
const fields = z.object({
  name: z.string().trim().min(1).max(120),
  channels: z.array(z.enum(tokenChannels)).min(1).max(2).transform(values => [...new Set(values)]),
  actions: z.array(z.enum(tokenActions)).max(8).transform(values => [...new Set(values)]),
  tagRules: tagRulesSchema.nullable().optional(),
  readTags: scopes,
  writeTags: scopes,
  expiresAt: z.date().nullable(),
});

const select = {
  id: true, name: true, tokenPrefix: true, enabled: true,
  channels: true, actions: true, tagRules: true, readTags: true, writeTags: true,
  expiresAt: true, lastUsedAt: true, revokedAt: true, createdAt: true, updatedAt: true,
} satisfies Prisma.accessTokenSelect;

function withDerivedRules<T extends { actions?: string[]; tagRules?: TagRule[] | null }>(input: T, previousActions: string[] = []) {
  const { tagRules, ...data } = input;
  if (!tagRules?.length) return { ...data, tagRules: tagRules === null ? Prisma.DbNull : tagRules };
  const granted = tagRules.flatMap(rule => rule.actions);
  return {
    ...data, tagRules,
    actions: [...new Set([...(data.actions ?? previousActions).filter(action => !noteActions.some(noteAction => noteAction === action)), ...granted])],
    readTags: tagRules.filter(rule => rule.actions.includes('read')).map(rule => rule.tag),
    writeTags: tagRules.filter(rule => rule.actions.some(action => action !== 'read')).map(rule => rule.tag),
  };
}

function ensureChanged(count: number) {
  if (count !== 1) throw new TRPCError({ code: 'NOT_FOUND' });
}

export const accessTokenRouter = router({
  list: manage.query(({ ctx }) => prisma.accessToken.findMany({
    where: { userId: Number(ctx.id) }, select, orderBy: { id: 'desc' },
  })),
  create: mutate.input(fields.extend({
    customSecret: z.string().regex(/^(?:blk_)?[A-Za-z0-9_-]+$/).max(260).refine(value => value.replace(/^blk_/, '').length >= 16 && value.replace(/^blk_/, '').length <= 256).optional(),
    channels: fields.shape.channels.default(['api', 'mcp']),
    actions: fields.shape.actions.optional(),
    readTags: scopes.default([]), writeTags: scopes.default([]), expiresAt: z.date().nullable().default(null),
  })).mutation(async ({ ctx, input }) => {
    const { customSecret, ...fields } = input;
    const legacy = fields.tagRules === undefined && !containsCapabilities(fields.actions)
      && (fields.readTags.length > 0 || fields.writeTags.length > 0 || fields.actions !== undefined);
    const data = withDerivedRules({
      ...fields,
      tagRules: legacy ? undefined : (fields.tagRules ?? []),
      actions: fields.actions ?? (legacy ? ['read', 'create', 'update'] : ['read', 'create', 'update', 'comment', 'ai']),
    });
    const generated = generateAccessToken();
    const token = customSecret ? (customSecret.startsWith('blk_') ? customSecret : 'blk_' + customSecret) : generated.token;
    const tokenHash = hashAccessToken(token);
    if (await prisma.accessToken.findUnique({ where: { tokenHash } })) {
      throw new TRPCError({ code: 'CONFLICT', message: 'access-token-secret-conflict' });
    }
    try {
      const item = await prisma.accessToken.create({ data: { ...data, tokenHash, tokenPrefix: token.slice(0, 12), userId: Number(ctx.id) }, select });
      return { ...item, token };
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') throw new TRPCError({ code: 'CONFLICT', message: 'access-token-secret-conflict' });
      throw error;
    }
  }),
  update: mutate.input(fields.partial().extend({ id, enabled: z.boolean().optional() }))
    .mutation(async ({ ctx, input }) => {
      const { id, ...fields } = input;
      const where = { id, userId: Number(ctx.id), revokedAt: null };
      let data = withDerivedRules(fields);
      if ((fields.tagRules === undefined && (fields.actions !== undefined || fields.readTags !== undefined || fields.writeTags !== undefined))
        || (fields.tagRules?.length && !fields.actions)) {
        const existing = await prisma.accessToken.findFirst({ where, select: { tagRules: true, actions: true } });
        if (!existing) throw new TRPCError({ code: 'NOT_FOUND' });
        const rules = fields.tagRules ?? tagRulesSchema.safeParse(existing.tagRules).data
          ?? (containsCapabilities(fields.actions) ? [] : undefined);
        data = withDerivedRules({ ...fields, tagRules: rules }, existing.actions);
      }
      const { count } = await prisma.accessToken.updateMany({
        where: { id, userId: Number(ctx.id), revokedAt: null }, data,
      });
      ensureChanged(count);
    }),
  revoke: mutate.input(z.object({ id })).mutation(async ({ ctx, input }) => {
    const { count } = await prisma.accessToken.updateMany({
      where: { id: input.id, userId: Number(ctx.id), revokedAt: null },
      data: { revokedAt: new Date(), enabled: false },
    });
    ensureChanged(count);
  }),
  delete: mutate.input(z.object({ id })).mutation(async ({ ctx, input }) => {
    const { count } = await prisma.accessToken.deleteMany({ where: { id: input.id, userId: Number(ctx.id) } });
    ensureChanged(count);
  }),
});
