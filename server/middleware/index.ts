/**
 * This is your entry point to setup the root configuration for tRPC on the server.
 * - `initTRPC` should only be used once per app.
 * - We export only the functionality that we use so we can enforce which base procedures should be used
 *
 * Learn how to create protected base procedures and other things below:
 * @link https://trpc.io/docs/v11/router
 * @link https://trpc.io/docs/v11/procedures
 */

import { initTRPC, TRPCError } from '@trpc/server';
import type { Context } from '../context';
import superjson from 'superjson'
import { OpenApiMeta } from 'trpc-to-openapi';
import { isScopeGranted } from '../lib/permissions';

export const t = initTRPC.context<Context>().meta<OpenApiMeta>().create({
  transformer: superjson,
  errorFormatter({ shape }) {
    return shape;
  },
});

export const router = t.router;
// Some public resolvers also act on an optional signed-in identity.
export const publicProcedure = t.procedure.use(({ ctx, path, next }) => {
  if (path !== 'config.list' && !isScopeGranted(ctx.permissions, path)) {
    throw new TRPCError({ code: 'FORBIDDEN' });
  }
  return next();
});
export const authProcedure = t.procedure.use(async ({ ctx, next, path }) => {
  //@ts-ignore
  if (!ctx?.name || ctx?.requiresTwoFactor) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: 'Unauthorized'
    })
  }
  if (!isScopeGranted(ctx.permissions, path)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: 'This token does not have permission to access this endpoint'
    });
  }

  return next({
    ctx,
    ...{ id: ctx.sub }
  })
})


export const demoAuthMiddleware = t.middleware(async ({ ctx, next }) => {
  if (process.env.IS_DEMO) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: 'The operation is rejected because this is a demo environment'
    })
  }
  return next({
    ctx
  });
});

export const superAdminAuthMiddleware = t.middleware(async ({ ctx, next }) => {
  // A restricted token must never reach an admin-only procedure, even when the account behind it
  // is a super admin: its `role` claim is inherited from the account and is not a grant.
  if (ctx.permissions !== undefined || ctx.managedAccess) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: 'This token does not have permission to access this endpoint'
    })
  }
  if (ctx.role !== 'superadmin') {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: 'You are not allowed to perform this operation'
    })
  }
  return next({
    ctx
  });
});


export const mergeRouters = t.mergeRouters;