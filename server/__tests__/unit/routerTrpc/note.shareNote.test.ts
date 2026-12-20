import { describe, test, expect, mock, beforeEach } from 'bun:test';

// Prisma skips undefined on update. Check what the resolver writes for a
// dated share when "Permanent Valid" omits expireAt.
const existingShare = {
  id: 7,
  isShare: true,
  shareEncryptedUrl: 'abc12345',
  shareExpiryDate: new Date('2030-01-01T00:00:00Z'),
};
type ShareUpdate = { shareExpiryDate?: Date | null; shareEncryptedUrl: string };
const update = mock(({ data }: { data: ShareUpdate }) =>
  Promise.resolve({ ...existingShare, ...data }),
);
mock.module('../../../prisma', () => ({
  prisma: { notes: { findFirst: async () => existingShare, update } },
}));

// Modules `routerTrpc/note.ts` imports but `shareNote` does not use.
mock.module('../../../aiServer', () => ({ AiService: {} }));
mock.module('../../../aiServer/aiModelFactory', () => ({ AiModelFactory: {} }));
mock.module('../../../lib/helper', () => ({ SendWebhook: () => {} }));
mock.module('../../../lib/files', () => ({ FileService: {} }));
mock.module('../../../routerTrpc/config', () => ({ getGlobalConfig: async () => ({}) }));

function createProcedureBuilder(): any {
  const builder: any = {};
  const self = () => builder;
  builder.input = self;
  builder.output = self;
  builder.use = self;
  builder.meta = self;
  builder.mutation = (resolver: any) => ({ _resolver: resolver });
  builder.query = (resolver: any) => ({ _resolver: resolver });
  return builder;
}
mock.module('../../../middleware', () => ({
  router: (procedures: any) => procedures,
  authProcedure: createProcedureBuilder(),
  publicProcedure: createProcedureBuilder(),
  demoAuthMiddleware: {},
}));

const { noteRouter } = await import('../../../routerTrpc/note');
const shareNote = (input: any, ctx: any) => (noteRouter as any).shareNote._resolver({ input, ctx });

describe('shareNote expiry', () => {
  beforeEach(() => {
    update.mockClear();
  });

  test('clears the stored expiry when no expireAt is given', async () => {
    await shareNote({ id: 7, isCancel: false }, { id: 1 });

    const data = update.mock.calls[0][0].data;
    expect(data.shareExpiryDate).toBeNull();
    expect(data.shareEncryptedUrl).toBe('abc12345');
  });

  test('stores expireAt when one is given', async () => {
    const expireAt = new Date('2031-02-03T04:05:06Z');
    await shareNote({ id: 7, isCancel: false, expireAt }, { id: 1 });

    expect(update.mock.calls[0][0].data.shareExpiryDate).toEqual(expireAt);
  });
});
