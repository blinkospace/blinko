import { afterEach, beforeEach, describe, expect, mock, setSystemTime, test } from 'bun:test';
import { NoteType } from '../../../../shared/lib/types';

type ArchiveConfig = { autoArchivedDays?: number | null };
type NoteFilter = { type: NoteType; createdAt: { lt: Date } };

const notes = [
  { id: 10, type: NoteType.BLINKO, createdAt: new Date('2025-04-01T00:00:00Z') },
  { id: 45, type: NoteType.BLINKO, createdAt: new Date('2025-02-25T00:00:00Z') },
  { id: 100, type: NoteType.BLINKO, createdAt: new Date('2025-01-01T00:00:00Z') },
];

const list = mock(async (): Promise<ArchiveConfig> => ({}));
const findMany = mock(async ({ where }: { where: NoteFilter }) =>
  notes.filter(note => note.type === where.type && note.createdAt < where.createdAt.lt)
);
const updateMany = mock(async (_args: unknown) => ({ count: 0 }));

mock.module('../../../prisma', () => ({ prisma: { notes: { findMany, updateMany } } }));
mock.module('../../../routerTrpc/_app', () => ({ adminCaller: { config: { list } } }));
mock.module('../../../lib/pgBoss', () => ({ getPgBoss: mock() }));

const { ArchiveJob } = await import('../../../jobs/archivejob');

class TestArchiveJob extends ArchiveJob {
  static run() {
    return super.RunTask();
  }
}

describe('ArchiveJob', () => {
  beforeEach(() => {
    setSystemTime(new Date('2025-04-11T00:00:00Z'));
    list.mockClear();
    findMany.mockClear();
    updateMany.mockClear();
  });

  afterEach(() => {
    setSystemTime();
  });

  const cases: [string, ArchiveConfig, string, number[]][] = [
    ['defaults to 90 days when absent', {}, '2025-01-11T00:00:00Z', [100]],
    ['defaults to 90 days when null', { autoArchivedDays: null }, '2025-01-11T00:00:00Z', [100]],
    ['respects an explicit 30 days', { autoArchivedDays: 30 }, '2025-03-12T00:00:00Z', [45, 100]],
  ];

  test.each(cases)('%s', async (_name, config, cutoff, ids) => {
    list.mockResolvedValueOnce(config);

    await TestArchiveJob.run();

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith({
      where: { type: NoteType.BLINKO, createdAt: { lt: new Date(cutoff) } },
    });
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: { in: ids } },
      data: { isArchived: true },
    });
  });
});
