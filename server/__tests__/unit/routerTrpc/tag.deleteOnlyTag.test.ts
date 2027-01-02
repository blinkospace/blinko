import { describe, test, expect, mock, beforeEach } from 'bun:test';

/**
 * "Delete Tag" (deleteOnlyTag) must remove only the chosen tag path from the note text,
 * not other tags whose name ends with it, and must keep parent tags on the note.
 * Prisma is replaced with a small in-memory store so the real resolver in
 * `routerTrpc/tag.ts` runs.
 */
type Tag = { id: number; name: string; parent: number; accountId: number };
let tags: Tag[] = [];
let notes: { id: number; content: string }[] = [];
let links: { noteId: number; tagId: number }[] = [];

const prisma = {
  tag: {
    findFirst: mock(async ({ where }: any) => {
      const t = tags.find((i) => i.id === where.id && (where.accountId == null || i.accountId === where.accountId));
      return t ? { ...t, tagsToNote: links.filter((l) => l.tagId === t.id) } : null;
    }),
    findMany: mock(async ({ where }: any) =>
      tags.filter((i) => i.parent === where.parent && (where.accountId == null || i.accountId === where.accountId)),
    ),
    delete: mock(async ({ where }: any) => {
      tags = tags.filter((i) => i.id !== where.id);
    }),
  },
  notes: {
    findFirst: mock(async ({ where }: any) => notes.find((i) => i.id === where.id) ?? null),
    update: mock(async ({ where, data }: any) => {
      notes.find((i) => i.id === where.id)!.content = data.content;
    }),
  },
  tagsToNote: {
    deleteMany: mock(async ({ where }: any) => {
      links = links.filter((l) => !(l.noteId === where.noteId && where.tagId.in.includes(l.tagId)));
    }),
    count: mock(async ({ where }: any) => links.filter((l) => l.tagId === where.tagId).length),
  },
};
mock.module('../../../prisma', () => ({ prisma }));
mock.module('@prisma/client', () => ({ Prisma: {} }));
mock.module('../../../routerTrpc/_app', () => ({ userCaller: () => ({}) }));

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

const { tagRouter } = await import('../../../routerTrpc/tag');
const deleteOnlyTag = (id: number) => (tagRouter as any).deleteOnlyTag._resolver({ input: { id }, ctx: { id: 1 } });

describe('tags deleteOnlyTag', () => {
  beforeEach(() => {
    tags = [];
    notes = [];
    links = [];
  });

  test('does not strip other tags whose name ends with the deleted tag name', async () => {
    tags = [
      { id: 1, name: 'work', parent: 0, accountId: 1 },
      { id: 2, name: 'homework', parent: 0, accountId: 1 },
    ];
    notes = [{ id: 10, content: 'Finish slides #work #homework' }];
    links = [{ noteId: 10, tagId: 1 }, { noteId: 10, tagId: 2 }];

    await deleteOnlyTag(1);

    expect(notes[0].content).toBe('Finish slides  #homework');
    expect(links).toEqual([{ noteId: 10, tagId: 2 }]);
    expect(tags.map((i) => i.name)).toEqual(['homework']);
  });

  test('keeps the parent tag when a nested tag is deleted', async () => {
    tags = [
      { id: 1, name: 'home', parent: 0, accountId: 1 },
      { id: 2, name: 'shopping', parent: 1, accountId: 1 },
      { id: 3, name: 'garden', parent: 1, accountId: 1 },
    ];
    notes = [
      { id: 10, content: 'Groceries #home/shopping milk' },
      { id: 11, content: 'Paint fence #home/garden' },
    ];
    links = [
      { noteId: 10, tagId: 1 }, { noteId: 10, tagId: 2 },
      { noteId: 11, tagId: 1 }, { noteId: 11, tagId: 3 },
    ];

    const fullName = await (tagRouter as any).fullTagNameById._resolver({ input: { id: 2 }, ctx: { id: 1 } });
    expect(fullName).toBe('#home/shopping');
    await deleteOnlyTag(2);

    expect(notes.map((i) => i.content)).toEqual(['Groceries #home milk', 'Paint fence #home/garden']);
    expect(links).toContainEqual({ noteId: 10, tagId: 1 });
    expect(links).not.toContainEqual({ noteId: 10, tagId: 2 });
    expect(tags.map((i) => i.name).sort()).toEqual(['garden', 'home']);
  });

  test('deleting a parent tag removes its children from the text', async () => {
    tags = [
      { id: 1, name: 'work', parent: 0, accountId: 1 },
      { id: 2, name: 'project', parent: 1, accountId: 1 },
    ];
    notes = [{ id: 10, content: '#work/project plan' }];
    links = [{ noteId: 10, tagId: 1 }, { noteId: 10, tagId: 2 }];

    await deleteOnlyTag(1);

    expect(notes[0].content).toBe('plan');
    expect(links).toEqual([]);
    expect(tags).toEqual([]);
  });
});
