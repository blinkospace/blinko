import type { LanguageModelV1CallOptions, LanguageModelV1FunctionToolCall } from '@ai-sdk/provider';
import { EventStreamCodec } from '@smithy/eventstream-codec';
import { fromUtf8, toUtf8 } from '@smithy/util-utf8';
import { Ajv } from 'ajv';
import { z } from 'zod/v3';

type Mode = LanguageModelV1CallOptions['mode'];
const toolId = /^[a-zA-Z0-9_-]{1,64}$/;

// The AI SDK executes streamed calls one by one. Validate the *entire*
// proposed batch against the tools actually offered for this turn first.
export function validateToolBatch(calls: LanguageModelV1FunctionToolCall[], mode: Mode) {
  const tools = mode.type === 'regular' ? mode.tools : mode.type === 'object-tool' ? [mode.tool] : [];
  const ids = new Set<string>();
  for (const call of calls) {
    const tool = tools?.find(t => t.type === 'function' && t.name === call.toolName);
    if (tool?.type !== 'function' || !toolId.test(call.toolCallId) || ids.has(call.toolCallId)) {
      throw new Error('Unknown or duplicate Bedrock tool call');
    }
    ids.add(call.toolCallId);
    try {
      const args: unknown = JSON.parse(call.args || '{}');
      // A schema converter can return a draft URL with no actual schema.
      // Only the AI SDK has the original validator for a single such call.
      const missingSchema = Object.keys(tool.parameters).every(key => key === '$schema');
      if (args === null || typeof args !== 'object' || Array.isArray(args) ||
        (missingSchema && calls.length > 1) ||
        !new Ajv({ strict: false, logger: false }).validate(tool.parameters, args)) {
        throw new Error();
      }
    } catch {
      throw new Error('Invalid Bedrock tool arguments');
    }
  }
}

function validateStop(reason: string, hasTools: boolean) {
  if (hasTools ? reason !== 'tool_use' : reason !== 'end_turn' && reason !== 'stop_sequence') {
    throw new Error('Bedrock returned an incomplete, filtered or inconsistent turn');
  }
}

const content = z.union([
  z.object({ text: z.string() }).strict(),
  z.object({ reasoningContent: z.object({ reasoningText: z.object({ text: z.string() }) }) }).strict(),
  z.object({ toolUse: z.object({ toolUseId: z.string().regex(toolId), name: z.string().min(1), input: z.record(z.unknown()) }) }).strict()
]);
const reply = z.object({
  output: z.object({ message: z.object({ role: z.literal('assistant'), content: z.array(content).min(1) }) }),
  stopReason: z.string()
});

// Version 2 of the Bedrock adapter drops exception frames, partial final
// frames and unsupported union members. Validate before that information is
// lost. Pass complete frames straight through to preserve incremental text.
function checkedFrames() {
  const codec = new EventStreamCodec(toUtf8, fromUtf8);
  let pending = new Uint8Array();
  let started = false;
  let stopped = false;
  let complete = false;
  let index = 0;
  let block: 'toolUse' | 'text' | 'reasoningContent' | undefined;
  let hasTools = false;
  const invalid = () => { throw new Error('Incomplete Bedrock Converse stream'); };

  function accept(type: string, event: any) {
    if (complete) invalid();
    if (type === 'messageStart' && !started && event.role === 'assistant') {
      started = true;
    } else if (type === 'metadata' && stopped) {
      complete = true;
    } else if (!started || stopped) {
      invalid();
    } else if (type === 'messageStop' && !block) {
      validateStop(event.stopReason, hasTools);
      stopped = true;
    } else if (event.contentBlockIndex !== index) {
      invalid();
    } else if (type === 'contentBlockStart' && !block && event.start?.toolUse) {
      hasTools = true;
      block = 'toolUse';
    } else if (type === 'contentBlockDelta') {
      const fields = Object.keys(event.delta ?? {});
      if (fields.length !== 1 || !['toolUse', 'text', 'reasoningContent'].includes(fields[0])) invalid();
      if (!block && fields[0] !== 'toolUse') block = fields[0] as 'text' | 'reasoningContent';
      if (fields[0] !== block) invalid();
    } else if (type === 'contentBlockStop' && block) {
      index++;
      block = undefined;
    } else {
      invalid();
    }
  }

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      const bytes = new Uint8Array(pending.length + chunk.length);
      bytes.set(pending);
      bytes.set(chunk, pending.length);
      pending = bytes;
      while (pending.length >= 4) {
        const size = new DataView(pending.buffer, pending.byteOffset, 4).getUint32(0);
        if (size < 16 || size > 16 * 1024 * 1024 + 128 * 1024 + 16) invalid();
        if (pending.length < size) break;
        const frame = pending.subarray(0, size);
        pending = pending.subarray(size);
        const { headers, body } = codec.decode(frame);
        if (headers[':message-type']?.value !== 'event') invalid();
        let event: unknown;
        try {
          event = JSON.parse(toUtf8(body));
        } catch {
          invalid();
        }
        accept(String(headers[':event-type']?.value), event);
        controller.enqueue(frame);
      }
    },
    flush() {
      if (pending.length || !complete) invalid();
    }
  });
}

export async function checkedBedrockResponse(response: Response, streaming: boolean): Promise<Response> {
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    // Provider bodies can echo credentials. Only pass the status to the SDK.
    return Response.json({ message: `Bedrock request failed (HTTP ${response.status}). Check model access and AWS credentials.` },
      { status: response.status });
  }
  if (streaming) {
    if (!response.body) throw new Error('Missing Bedrock response stream');
    return new Response(response.body.pipeThrough(checkedFrames()), { headers: response.headers });
  }
  const data = await response.json().catch(() => null);
  const result = reply.safeParse(data);
  if (!result.success) throw new Error('Invalid Bedrock Converse response');
  validateStop(result.data.stopReason, result.data.output.message.content.some(part => 'toolUse' in part));
  return Response.json(data);
}

/** Nova may put one or more leading thinking blocks in the text channel. */
export function answerText(modelId: string) {
  let filtering = /(?:^|[/.])amazon\.nova-lite-v1:0$/.test(modelId);
  let buffer = '';
  let stripped = false;
  return (chunk: string, final = false) => {
    if (!filtering) return chunk;
    buffer += chunk;
    while (buffer.trimStart().startsWith('<thinking>')) {
      const end = buffer.indexOf('</thinking>');
      if (end < 0) {
        if (final) throw new Error('Incomplete Bedrock thinking block');
        return '';
      }
      buffer = buffer.slice(end + '</thinking>'.length);
      stripped = true;
    }
    if (!final && '<thinking>'.startsWith(buffer.trimStart())) return '';
    filtering = false;
    return stripped ? buffer.trimStart() : buffer;
  };
}
