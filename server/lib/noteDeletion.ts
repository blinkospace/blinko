import { Prisma } from '@prisma/client';
import { AiModelFactory } from '../aiServer/aiModelFactory';
import type { Context } from '../context';
import { prisma } from '../prisma';
import { assertManagedNoteAction } from './accessTokenNotes';
import { FileService } from './files';
import { SendWebhook } from './helper';

export async function deleteNotes(ids: number[], ctx: Context) {
  if (!ctx.managedAccess) {
    await deleteNoteRecords(ids, ctx, prisma, false);
    return { ok: true };
  }

  const notes = await prisma.$transaction(async tx => {
    await assertManagedNoteAction(tx, ctx, 'delete', ids);
    return deleteNoteRecords(ids, ctx, tx, true);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

  for (const note of notes) {
    SendWebhook({ ...note }, 'delete', ctx);
    await deleteNoteFiles(note.attachments);
    AiModelFactory.queryAndDeleteVectorById(note.id);
  }
  return { ok: true };
}

async function deleteNoteRecords(ids: number[], ctx: Context, db: Prisma.TransactionClient, deferEffects: boolean) {
  const accountId = Number(ctx.id);
  const notes = await db.notes.findMany({
    where: { id: { in: ids }, accountId },
    include: { tags: { include: { tag: true } }, attachments: true, references: true, referencedBy: true },
  });

  for (const note of notes) {
    if (!deferEffects) SendWebhook({ ...note }, 'delete', ctx);
    await db.tagsToNote.deleteMany({ where: { noteId: note.id } });
    await db.noteReference.deleteMany({ where: { OR: [{ fromNoteId: note.id }, { toNoteId: note.id }] } });

    const tagIds = note.tags?.map(row => row.tagId) ?? [];
    if (tagIds.length) {
      await db.tag.deleteMany({ where: { id: { in: tagIds }, accountId, tagsToNote: { none: {} } } });
    }

    if (note.attachments?.length) {
      if (!deferEffects) await deleteNoteFiles(note.attachments);
      await db.attachments.deleteMany({ where: { id: { in: note.attachments.map(attachment => attachment.id) } } });
    }
    if (!deferEffects) AiModelFactory.queryAndDeleteVectorById(note.id);
  }

  await db.comments.deleteMany({ where: { noteId: { in: ids } } });
  await db.notes.deleteMany({ where: { id: { in: ids }, accountId } });
  await db.noteHistory.deleteMany({ where: { noteId: { in: ids }, accountId } });
  return notes;
}

async function deleteNoteFiles(attachments: { path: string }[] = []) {
  for (const attachment of attachments) {
    try {
      await FileService.deleteFile(attachment.path);
    } catch (error) {
      console.log('delete attachment error:', error);
    }
  }
}
