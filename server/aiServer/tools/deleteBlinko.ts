import { createTool } from '@mastra/core/tools';
import { z } from 'zod/v3';
import { createToolCaller } from './toolCaller';

export const deleteBlinkoTool = createTool({
  id: 'delete-blinko-tool',
  description: 'you are a blinko assistant,you can use api to delete blinko,save to database',
  //@ts-ignore
  inputSchema: z.object({
    ids: z.array(z.number()),
    token: z.string().optional().describe("internal use, do not pass!")
  }),
  execute: async ({ context, runtimeContext }) => {
    try {
      const caller = await createToolCaller({
        token: context.token,
        runtimeContext,
      });
      const note = await caller.notes.trashMany({
        ids: context.ids
      })
      return true
    } catch (error) {
      console.log(error)
      return error.message
    }
  }
});