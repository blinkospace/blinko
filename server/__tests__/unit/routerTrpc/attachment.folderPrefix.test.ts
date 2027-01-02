import { describe, test, expect, mock, beforeEach } from 'bun:test';

/**
 * Folder delete and folder rename must only touch attachments in the chosen
 * folder and its subfolders. A sibling folder whose name merely starts with the
 * same text (`Workshop` next to `Work`) must be left alone.
 *
 * Folder paths are stored comma separated in `perfixPath` (`Work,2024`), so the
 * chosen folder matches `Work` exactly or `Work,` followed by more path.
 */

let rows: any[] = [];

const deleteFile = mock((_path: string) => Promise.resolve());
const moveFile = mock((_from: string, _to: string) => Promise.resolve());
mock.module('../../../lib/files', () => ({ FileService: { deleteFile, moveFile } }));

// Evaluates just the parts of a Prisma `where` that attachment.ts uses.
function matches(row: any, where: any): boolean {
  return Object.entries(where).every(([key, value]: [string, any]) => {
    if (key === 'OR') return value.some((item: any) => matches(row, item));
    if (key === 'AND') return Array.isArray(value) ? value.every((item) => matches(row, item)) : matches(row, value);
    if (key === 'note') return !!row.note && matches(row.note, value);
    if (value && typeof value === 'object' && 'startsWith' in value) {
      return typeof row[key] === 'string' && row[key].startsWith(value.startsWith);
    }
    return row[key] === value;
  });
}

const attachments = {
  findMany: mock(({ where }: any) => Promise.resolve(rows.filter((row) => matches(row, where)))),
  update: mock(({ where, data }: any) => {
    Object.assign(rows.find((row) => row.id === where.id), data);
    return Promise.resolve();
  }),
};
mock.module('../../../prisma', () => ({
  prisma: { $transaction: (fn: any) => fn({ attachments }) },
}));
mock.module('@prisma/client', () => ({ Prisma: {} }));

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
}));

const { attachmentsRouter } = await import('../../../routerTrpc/attachment');
const run = (name: 'delete' | 'rename', input: any) =>
  (attachmentsRouter as any)[name]._resolver({ input, ctx: { id: 1 } });

const file = (id: number, perfixPath: string) => ({
  id,
  perfixPath,
  path: `/api/file/${perfixPath.split(',').join('/')}/f${id}.png`,
  note: { accountId: 1 },
});

beforeEach(() => {
  rows = [
    file(1, 'Work'),
    file(2, 'Work,2024'),
    file(3, 'Workshop'),
    file(4, 'Work 2025'),
    file(5, 'Workshop,Photos'),
    { ...file(7, 'Work'), note: { accountId: 2 } },
    { ...file(8, 'Work'), note: null, accountId: 1 },
  ];
  attachments.findMany.mockClear();
  deleteFile.mockClear();
  moveFile.mockClear();
});

describe('attachments folder delete', () => {
  test('deletes the folder and its subfolders only', async () => {
    await run('delete', { isFolder: true, folderPath: 'Work' });
    expect(deleteFile.mock.calls.map((c) => c[0]).sort()).toEqual([
      '/api/file/Work/2024/f2.png',
      '/api/file/Work/f1.png',
    ]);
  });

  test('escapes LIKE metacharacters only in the descendant prefix', async () => {
    await run('delete', { isFolder: true, folderPath: 'Q_1,50%\\off' });
    expect(attachments.findMany.mock.calls[0][0].where.OR).toEqual([
      { perfixPath: 'Q_1,50%\\off' },
      { perfixPath: { startsWith: 'Q\\_1,50\\%\\\\off,' } },
    ]);
  });

  test('deletes a nested folder without touching its prefix siblings', async () => {
    rows.push(file(6, 'Work,2024-archive'));
    await run('delete', { isFolder: true, folderPath: 'Work,2024' });
    expect(deleteFile.mock.calls.map((c) => c[0])).toEqual(['/api/file/Work/2024/f2.png']);
  });
});

describe('attachments folder rename', () => {
  test('renames the folder and its subfolders, not prefix siblings', async () => {
    await run('rename', { isFolder: true, oldFolderPath: 'Work', newName: 'Jobs' });
    expect(rows.map((r) => r.perfixPath)).toEqual([
      'Jobs',
      'Jobs,2024',
      'Workshop',
      'Work 2025',
      'Workshop,Photos',
      'Work',
      'Jobs',
    ]);
    expect(moveFile.mock.calls).toEqual([
      ['/api/file/Work/f1.png', '/api/file/Jobs/f1.png'],
      ['/api/file/Work/2024/f2.png', '/api/file/Jobs/2024/f2.png'],
      ['/api/file/Work/f8.png', '/api/file/Jobs/f8.png'],
    ]);
  });
});
