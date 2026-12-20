import type { LibSQLVector } from '@mastra/libsql';

type VectorStore = Pick<LibSQLVector, 'query'>;
type Result = Awaited<ReturnType<VectorStore['query']>>[number];

export async function queryScopedVectors(
  store: VectorStore, embedding: number[], noteIds: number[], topK: number, minScore: number,
) {
  const ranked: Result[] = [];
  // Keep each IN expression below SQLite's parameter limit.
  for (let offset = 0; offset < noteIds.length; offset += 500) {
    const ids = noteIds.slice(offset, offset + 500);
    const distinct = new Map<number, Result>();
    const limit = Math.min(topK, ids.length);
    // Multiple text or attachment chunks may belong to the same note.
    for (let candidates = limit; candidates > 0; candidates *= 2) {
      const rows = await store.query({
        indexName: 'blinko', queryVector: embedding, topK: candidates,
        filter: { id: { $in: ids } },
      });
      for (const row of rows) {
        if (row.score < minScore) break;
        const id = Number(row.metadata?.id);
        if (!distinct.has(id)) distinct.set(id, row);
        if (distinct.size === limit) break;
      }
      if (distinct.size === limit || rows.length < candidates || rows[rows.length - 1].score < minScore) break;
    }
    ranked.push(...distinct.values());
  }
  return ranked.sort((a, b) => b.score - a.score).slice(0, topK);
}
