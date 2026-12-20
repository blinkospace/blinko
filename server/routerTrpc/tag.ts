import { router, authProcedure, demoAuthMiddleware } from '@server/middleware';
import { z } from 'zod';
import { prisma } from '@server/prisma';
import { userCaller } from './_app';
import { tagSchema } from '@shared/lib/prismaZodType';
import { createTagPathRemover, createTagPathRenamer } from '../lib/tagRename';

async function getTagPath(tag: { name: string; parent: number }, accountId: number) {
  const names = [tag.name];
  let parent = tag.parent;
  while (parent !== 0) {
    const ancestor = await prisma.tag.findFirst({ where: { id: parent, accountId } });
    if (!ancestor) break;
    names.unshift(ancestor.name);
    parent = ancestor.parent;
  }
  return names.join('/');
}

export const tagRouter = router({
  list: authProcedure
    .meta({ openapi: { method: 'GET', path: '/v1/tags/list', summary: 'Get user tags', protect: true, tags: ['Tag'] } })
    .input(z.void())
    .output(z.array(tagSchema))
    .query(async function ({ ctx }) {
      const tags = await prisma.tag.findMany({
        where: {
          accountId: Number(ctx.id)
        },
        orderBy: {
          sortOrder: 'asc'
        },
        distinct: ['id']
      });
      return tags;
    }),

  fullTagNameById: authProcedure
    .input(z.object({
      id: z.number()
    }))
    .output(z.string())
    .query(async function ({ input, ctx }) {
      const { id } = input
      const tag = await prisma.tag.findFirst({ where: { id, accountId: Number(ctx.id) } })
      if (!tag) {
        throw new Error('Tag not found')
      }

      return '#' + await getTagPath(tag, Number(ctx.id));
    }),
  updateTagMany: authProcedure
    .meta({
      openapi: {
        method: 'POST', path: '/v1/tags/batch-update', summary: 'Batch update tags',
        description: 'Batch update tags and add tag to notes', protect: true, tags: ['Tag']
      }
    })
    .input(z.object({
      ids: z.array(z.number()),
      tag: z.string()
    }))
    .output(z.boolean())
    .mutation(async function ({ input, ctx }) {
      const { ids, tag } = input
      const notes = await prisma.notes.findMany({ where: { id: { in: ids }, accountId: Number(ctx.id) } })
      for (const note of notes) {
        const newContent = `${note.content} #${tag}`
        await userCaller(ctx).notes.upsert({ content: newContent, id: note.id, type: note.type })
      }
      return true
    }),
  updateTagName: authProcedure
    .meta({
      openapi: {
        method: 'POST', path: '/v1/tags/update-name', summary: 'Update tag name',
        description: 'Update tag name and update tag to notes', protect: true, tags: ['Tag']
      }
    })
    .input(z.object({
      oldName: z.string(),
      newName: z.string(),
      id: z.number()
    }))
    .output(z.boolean())
    .mutation(async function ({ input, ctx }) {
      const { id, oldName, newName } = input
      const tagToNote = await prisma.tagsToNote.findMany({ where: { tagId: id } })
      const noteIds = tagToNote.map(i => i.noteId)
      const hasTagNote = await prisma.notes.findMany({ where: { id: { in: noteIds }, accountId: Number(ctx.id) } })

      const renameTagPath = createTagPathRenamer(oldName, newName);
      for (const note of hasTagNote) {
        const updatedContent = renameTagPath(note.content);
        if (updatedContent !== note.content) {
          await userCaller(ctx).notes.upsert({ content: updatedContent, id: note.id, type: note.type })
        }
      }

      await prisma.tag.updateMany({
        where: { id, accountId: Number(ctx.id) },
        data: { name: newName }
      });

      return true
    }),
  updateTagIcon: authProcedure
    .meta({ openapi: { method: 'POST', path: '/v1/tags/update-icon', summary: 'Update tag icon', protect: true, tags: ['Tag'] } })
    .input(z.object({
      id: z.number(),
      icon: z.string()
    }))
    .output(tagSchema)
    .mutation(async function ({ input, ctx }) {
      const { id, icon } = input
      return await prisma.tag.update({ where: { id, accountId: Number(ctx.id) }, data: { icon } })
    }),
  deleteOnlyTag: authProcedure.use(demoAuthMiddleware)
    .meta({
      openapi: {
        method: 'POST', path: '/v1/tags/delete-only-tag', summary: 'Only delete tag name',
        description: 'Only delete tag name and remove tag from notes, but not delete notes', protect: true, tags: ['Tag']
      }
    })
    .input(z.object({
      id: z.number()
    }))
    .output(z.boolean())
    .mutation(async function ({ input, ctx }) {
      const { id } = input
      const tag = await prisma.tag.findFirst({
        where: {
          id,
          accountId: Number(ctx.id)
        },
        include: { tagsToNote: true }
      })

      if (!tag) return true

      const allNotesId = tag.tagsToNote.map(i => i.noteId)

      const accountId = Number(ctx.id)
      const removeTagPath = createTagPathRemover(await getTagPath(tag, accountId))

      // All notes share the same subtree. Ancestors stay linked.
      const tagIds = [tag.id]
      for (const parent of tagIds) {
        const children = await prisma.tag.findMany({ where: { parent, accountId } })
        tagIds.push(...children.map(child => child.id))
      }

      for (const noteId of allNotesId) {
        const note = await prisma.notes.findFirst({ where: { id: noteId, accountId } })
        if (!note) continue

        await prisma.notes.update({
          where: { id: note.id },
          data: { 
            content: removeTagPath(note.content).trim()
          }
        })

        await prisma.tagsToNote.deleteMany({ 
          where: { 
            noteId: note.id,
            tagId: {
              in: tagIds
            }
          } 
        })

        for (const tagId of tagIds) {
          const tagExists = await prisma.tag.findFirst({
            where: { id: tagId }
          });
          
          if (tagExists) {
            const tagUsageCount = await prisma.tagsToNote.count({
              where: { tagId }
            });

            if (tagUsageCount === 0) {
              await prisma.tag.delete({ where: { id: tagId } });
            }
          }
        }
      }
      return true
    }),
  deleteTagWithAllNote: authProcedure.use(demoAuthMiddleware)
    .meta({
      openapi: {
        method: 'POST', path: '/v1/tags/delete-tag-with-notes', summary: 'Delete tag and delete notes',
        description: 'Delete tag and delete notes', protect: true, tags: ['Tag']
      }
    })
    .input(z.object({
      id: z.number()
    }))
    .output(z.boolean())
    .mutation(async function ({ input, ctx }) {
      const { id } = input
      const tag = await prisma.tag.findFirst({ where: { id, accountId: Number(ctx.id) }, include: { tagsToNote: true } })
      const allNotesId = tag?.tagsToNote.map(i => i.noteId) ?? []
      await userCaller(ctx).notes.trashMany({ ids: allNotesId })
      await userCaller(ctx).tags.deleteOnlyTag({ id })
      return true
    }),
  updateTagOrder: authProcedure
    .input(z.object({
      id: z.number(),
      sortOrder: z.number()
    }))
    .mutation(async function ({ input, ctx }) {
      const { id, sortOrder } = input
      return await prisma.tag.update({
        where: { id, accountId: Number(ctx.id) },
        data: { sortOrder }
      })
    }),
})
