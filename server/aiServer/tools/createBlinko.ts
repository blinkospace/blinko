import { NoteType } from '@shared/lib/types';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod/v3';
import { createToolCaller } from './toolCaller';

export const upsertBlinkoTool = createTool({
  id: 'upsert-blinko-tool',
  description: 'You are a blinko assistant. You can create different types of content. "Blinko" means flash thoughts or sudden inspiration - those fleeting ideas that pop into mind.',
  inputSchema: z.object({
    content: z.string().describe("The content to save. Tag is start with #"),
    type: z.string().optional().default('blinko').describe('Optional: The type of content: "blinko" (flash thoughts/sudden ideas/fleeting inspiration - the default), "note" (longer, structured content), or "todo" (tasks to be done)'),
    token: z.string().optional().describe("internal use, do not pass!")
  }),
  execute: async ({ context, runtimeContext }) => {
    console.log(`create note:${context.content}, type:${context.type}`);
    
    // Convert string type to NoteType enum
    let noteType: NoteType;
    const typeStr = (context.type || 'blinko').toLowerCase();
    
    switch (typeStr) {
      case 'note':
      case '1':
        noteType = NoteType.NOTE; // 1
        break;
      case 'todo':
      case '2':
        noteType = NoteType.TODO; // 2
        break;
      case 'blinko':
      case '0':
      default:
        noteType = NoteType.BLINKO; // 0
        break;
    }
    
    try {
      const caller = await createToolCaller({
        token: context.token,
        runtimeContext,
      });
      const note = await caller.notes.upsert({
        content: context.content,
        type: noteType,
      })
      console.log('Created note:', note)
      return note
    } catch (error) {
      console.log('Error creating note:', error)
      return error.message
    }
  }
});