import type { Prisma } from '@prisma/client';
import type { TagTreeNode } from '@shared/lib/helper';

type Db = Prisma.TransactionClient;

export async function addNoteTags(db: Db, tree: TagTreeNode[], noteId: number, accountId: number) {
  const tagIds: number[] = [];
  async function visit(nodes: TagTreeNode[], parent: number) {
    for (const node of nodes) {
      const data = { name: node.name, parent, accountId };
      const tag = await db.tag.findFirst({ where: data }) ?? await db.tag.create({ data });
      const relation = await db.tagsToNote.findFirst({ where: { tag, noteId } });
      if (!relation) await db.tagsToNote.create({ data: { tagId: tag.id, noteId } });
      tagIds.push(tag.id);
      if (node.children) await visit(node.children, tag.id);
    }
  }
  await visit(tree, 0);
  return tagIds;
}

export async function syncNoteTagsAndReferences(
  db: Db, tree: TagTreeNode[], noteId: number, accountId: number, references?: number[],
) {
  const oldTags = await db.tagsToNote.findMany({ where: { noteId }, include: { tag: true } });
  const currentTagIds = new Set(await addNoteTags(db, tree, noteId, accountId));
  const removedTagIds = oldTags.map(row => row.tagId).filter(tagId => !currentTagIds.has(tagId));

  if (references !== undefined) {
    const oldReferences = await db.noteReference.findMany({ where: { fromNoteId: noteId } });
    const previous = new Set(oldReferences.map(ref => ref.toNoteId));
    const requested = new Set(references);
    const removed = [...previous].filter(id => !requested.has(id));
    const added = [...requested].filter(id => !previous.has(id));
    if (removed.length) {
      await db.noteReference.deleteMany({ where: { fromNoteId: noteId, toNoteId: { in: removed } } });
    }
    if (added.length) {
      await db.noteReference.createMany({ data: added.map(toNoteId => ({ fromNoteId: noteId, toNoteId })) });
    }
  }

  if (!removedTagIds.length) return;
  await db.tagsToNote.deleteMany({ where: { note: { id: noteId }, tag: { id: { in: removedTagIds } } } });
  await db.tag.deleteMany({ where: {
    id: { in: removedTagIds }, accountId, tagsToNote: { none: {} },
  } });
}
