import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { generateText, jsonSchema, streamText, tool } from 'ai';
import { EventStreamCodec } from '@smithy/eventstream-codec';
import { fromUtf8, toUtf8 } from '@smithy/util-utf8';
import { bedrockLanguageModel, bedrockSettings, completeBedrockTurn, listBedrockModels } from '../Bedrock';

const requests: Request[] = [];
const replies: Response[] = [];
const transport = (async (url: RequestInfo | URL, init?: RequestInit) => {
  expect(init?.redirect).toBe('error');
  requests.push(new Request(url, init));
  const response = replies.shift();
  if (!response) throw new Error('Unexpected request');
  return response;
}) as typeof fetch;

mock.module('@server/lib/proxy', () => ({ fetchWithProxy: async () => transport }));

const env = {
  BLINKO_BEDROCK_ENABLED: 'true',
  AWS_ACCESS_KEY_ID: 'synthetic',
  AWS_SECRET_ACCESS_KEY: 'test-secret',
  AWS_SESSION_TOKEN: 'test-session',
  AWS_BEARER_TOKEN_BEDROCK: 'unrelated',
  AWS_REGION: 'us-west-1'
};
const original = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
const region = 'us-east-1';
const modelKey = 'us.amazon.nova-lite-v1:0';
const codec = new EventStreamCodec(toUtf8, fromUtf8);
function frame(event: string, data: unknown, type = 'event') {
  return codec.encode({
    headers: {
      ':message-type': { type: 'string', value: type },
      [type === 'event' ? ':event-type' : ':exception-type']: { type: 'string', value: event },
      ':content-type': { type: 'string', value: 'application/json' }
    },
    body: fromUtf8(JSON.stringify(data))
  });
}
const start = frame('messageStart', { role: 'assistant' });
const stop = (stopReason = 'tool_use') => frame('messageStop', { stopReason });
const usage = { inputTokens: 3, outputTokens: 4, totalTokens: 7 };
const metadata = frame('metadata', { usage, metrics: { latencyMs: 1 } });
const exception = frame('modelStreamErrorException', { message: 'private' }, 'exception');
const call = (toolUseId = 'a', input = {}, name = 'lookup') => ({ toolUse: { toolUseId, name, input } });
function toolFrames(contentBlockIndex = 0, toolUseId = 'a', input = '{}', name = 'lookup') {
  return [
    frame('contentBlockStart', { contentBlockIndex, start: { toolUse: { toolUseId, name } } }),
    frame('contentBlockDelta', { contentBlockIndex, delta: { toolUse: { input } } }),
    frame('contentBlockStop', { contentBlockIndex })
  ];
}
function message(content: unknown[], stopReason = 'tool_use', role = 'assistant') {
  return Response.json({ output: { message: { role, content } }, stopReason, usage });
}
function streaming(frames: Uint8Array[]) {
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const bytes of frames) {
        controller.enqueue(bytes.slice(0, 3));
        controller.enqueue(bytes.slice(3));
      }
      controller.close();
    }
  }));
}

beforeEach(() => {
  Object.assign(process.env, env);
  requests.length = 0;
  replies.length = 0;
});

afterEach(() => {
  for (const [key, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('Bedrock Runtime', () => {
  test('rejects dot path segments and incomplete temporary credentials before signing', async () => {
    for (const id of ['.', '..', ' .. ']) {
      expect(() => bedrockLanguageModel(id, region, transport)).toThrow('model');
    }
    process.env.AWS_ACCESS_KEY_ID = 'ASIA-synthetic';
    delete process.env.AWS_SESSION_TOKEN;
    expect(() => bedrockLanguageModel(modelKey, region, transport)).toThrow('AWS_SESSION_TOKEN');
    process.env.AWS_SESSION_TOKEN = '';
    await expect(listBedrockModels(region, transport)).rejects.toThrow('AWS_SESSION_TOKEN');
    expect(requests).toHaveLength(0);
  });

  test('keeps provider errors out of the caller and rejects invalid text responses', async () => {
    const options = { model: bedrockLanguageModel(modelKey, region, transport), prompt: 'test', maxRetries: 0 };
    replies.push(Response.json({ message: 'private-marker' }, { status: 403 }));
    const failure = await generateText(options).then(() => '', error => String(error));
    expect(failure).toContain('HTTP 403');
    expect(failure).not.toContain('private-marker');
    for (const reason of ['guardrail_intervened', 'content_filtered', 'max_tokens']) {
      replies.push(message([{ text: 'partial' }], reason));
      await expect(generateText(options)).rejects.toThrow('Bedrock');
    }
    replies.push(message([{ text: 'user echo' }], 'end_turn', 'user'));
    await expect(generateText(options)).rejects.toThrow('Bedrock');
    replies.push(message([{ text: 'partial' }, { unsupported: true }], 'end_turn'));
    await expect(generateText(options)).rejects.toThrow('Bedrock');
  });

  test('validates the full batch before the SDK can execute any regular or streamed tool', async () => {
    const execute = mock(async () => 'done');
    const options = {
      model: bedrockLanguageModel(modelKey, region, transport),
      prompt: 'test',
      tools: {
        lookup: tool({
          parameters: jsonSchema<{ city?: string }>({ type: 'object', properties: { city: { type: 'string' } } }),
          execute
        })
      },
      maxRetries: 0,
      maxSteps: 1
    };
    for (const invalid of [
      message([call(), call()]), message([call()], 'tool_use', 'user'),
      message([call()], 'end_turn'), message([call()], 'max_tokens'),
      message([call()], 'guardrail_intervened'), message([call()], 'unknown'),
      message([call(), call('b', { city: 42 })]), message([call(), call('b', {}, 'other')])
    ]) {
      replies.push(invalid);
      await expect(generateText(options)).rejects.toThrow();
      expect(execute).not.toHaveBeenCalled();
    }
    const first = toolFrames();
    for (const tail of [
      [...toolFrames(1), stop(), metadata],
      [...toolFrames(0, 'b'), stop(), metadata],
      [...toolFrames(1, 'b', '{'), stop(), metadata],
      [...toolFrames(1, 'b', '{"city":42}'), stop(), metadata],
      [...toolFrames(1, 'b', '{}', 'unknown'), stop(), metadata],
      [...toolFrames(1, 'b').slice(0, 2), stop(), metadata],
      [exception, stop(), metadata],
      [stop(), metadata, exception],
      [stop(), metadata, new Uint8Array([7])],
      [stop()],
      [stop('end_turn'), metadata]
    ]) {
      replies.push(streaming([start, ...first, ...tail]));
      const errors: unknown[] = [];
      const result = streamText({ ...options, onError: ({ error }) => { errors.push(error); } });
      await result.consumeStream({ onError: error => errors.push(error) });
      expect(errors.length).toBeGreaterThan(0);
      expect(execute).not.toHaveBeenCalled();
    }
    replies.push(message([call('a', { city: 'Lima' }), call('b')]));
    await generateText(options);
    expect(execute).toHaveBeenCalledTimes(2);
    replies.push(streaming([start, ...toolFrames(0, 'c', ''), ...toolFrames(1, 'd', '{"city":"Lima"}'), stop(), metadata]));
    await streamText(options).consumeStream();
    expect(execute).toHaveBeenCalledTimes(4);
  });

  test('removes leading Nova thinking from both modes and preserves later markup', async () => {
    const options = { model: bedrockLanguageModel(modelKey, region, transport), prompt: 'test', maxRetries: 0 };
    const chunks = ['<thin', 'king>private</thi', 'nking>\n<thinking>two</thinking>', 'PONG <thinking>literal'];
    replies.push(message([{ text: chunks.join('') }], 'end_turn'));
    expect((await generateText(options)).text).toBe('PONG <thinking>literal');
    replies.push(streaming([start,
      ...chunks.map(text => frame('contentBlockDelta', { contentBlockIndex: 0, delta: { text } })),
      frame('contentBlockStop', { contentBlockIndex: 0 }), stop('end_turn'), metadata]));
    let text = '';
    for await (const chunk of streamText(options).textStream) text += chunk;
    expect(text).toBe('PONG <thinking>literal');
    replies.push(message([{ text: '<thinking>unfinished' }], 'end_turn'));
    await expect(generateText(options)).rejects.toThrow('Incomplete Bedrock thinking');
  });

  test('requires operator opt-in even when the server already has AWS credentials', async () => {
    delete process.env.BLINKO_BEDROCK_ENABLED;
    expect(() => bedrockLanguageModel(modelKey, region, transport)).toThrow('BLINKO_BEDROCK_ENABLED');
    await expect(listBedrockModels(region, transport)).rejects.toThrow('BLINKO_BEDROCK_ENABLED');
    expect(requests).toHaveLength(0);
  });

  test('rejects incomplete IAM credentials and untrusted regions before dispatch', async () => {
    delete process.env.AWS_SECRET_ACCESS_KEY;
    expect(() => bedrockLanguageModel(modelKey, region, transport)).toThrow('AWS_SECRET_ACCESS_KEY');
    for (const invalid of ['', 'us-east-1.example.org', 'us-east-1/', 'us-east-1@localhost']) {
      expect(() => bedrockSettings({ config: { region: invalid } })).toThrow('region');
      await expect(listBedrockModels(invalid, transport)).rejects.toThrow('region');
    }
    expect(requests).toHaveLength(0);
  });

  test('uses the saved region, signs a manual profile ID and returns the decoded answer', async () => {
    const { LLMProvider } = await import('../LLMProvider');
    const saved = bedrockSettings({ config: { region } });
    replies.push(Response.json({ message: 'denied' }, { status: 403 }));
    await expect(listBedrockModels(saved.config.region, transport)).rejects.toThrow('403');
    replies.push(Response.json({
      output: { message: { role: 'assistant', content: [{ text: 'PONG' }] } },
      stopReason: 'end_turn',
      usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 },
      metrics: { latencyMs: 50 }
    }));
    const model = await new LLMProvider().getLanguageModel({
      provider: 'Bedrock',
      region: saved.config.region,
      modelKey
    });
    const result = await generateText({ model, prompt: 'ping', maxTokens: 64, maxRetries: 0 });
    expect(result.text).toBe('PONG');
    expect(result.usage.completionTokens).toBe(2);
    expect(requests).toHaveLength(2);
    expect(requests[1].url).toBe('https://bedrock-runtime.us-east-1.amazonaws.com/model/us.amazon.nova-lite-v1%3A0/converse');
    for (const request of requests) {
      expect(request.headers.get('authorization')).toContain('/us-east-1/bedrock/aws4_request');
      expect(request.headers.get('x-amz-security-token')).toBe('test-session');
    }
    const body = await requests[1].json() as any;
    expect(body.messages[0].content).toEqual([{ text: 'ping' }]);
    expect(body.inferenceConfig.maxTokens).toBe(64);
  });

  test('rejects a successful HTTP stream that ends before any Converse events', async () => {
    replies.push(new Response(new Uint8Array()));
    const model = bedrockLanguageModel(modelKey, region, transport);
    const { stream } = await model.doStream({
      inputFormat: 'messages', mode: { type: 'regular' },
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'ping' }] }]
    });
    await expect(stream.getReader().read()).rejects.toThrow('Incomplete Bedrock Converse stream');
  });

  test('holds tool calls until a tool stop and final usage have arrived', async () => {
    const call = { type: 'tool-call', toolCallType: 'function', toolCallId: '1', toolName: 'read', args: '{}' } as const;
    const run = async (finishReason: 'tool-calls' | 'length', completionTokens: number) => {
      const source = new ReadableStream({
        start(controller) {
          controller.enqueue(call);
          controller.enqueue({ type: 'finish', finishReason, usage: { promptTokens: 2, completionTokens } });
          controller.close();
        }
      });
      const mode = { type: 'regular', tools: [{ type: 'function', name: 'read', parameters: { type: 'object' } }] } as const;
      return source.pipeThrough(completeBedrockTurn({ ...mode, tools: [...mode.tools] }, modelKey)).getReader().read();
    };
    await expect(run('tool-calls', Number.NaN)).rejects.toThrow('Incomplete Bedrock Converse stream');
    await expect(run('length', 3)).rejects.toThrow('Incomplete Bedrock tool call');
    expect((await run('tool-calls', 3)).value).toEqual(call);
  });

  test('lists streaming chat candidates across profile pages and clears them on a region change', async () => {
    const base = {
      modelId: 'amazon.nova-lite-v1:0',
      inputModalities: ['TEXT', 'IMAGE'],
      outputModalities: ['TEXT'],
      responseStreamingSupported: true,
      modelLifecycle: { status: 'ACTIVE' },
      inferenceTypesSupported: ['INFERENCE_PROFILE']
    };
    const profile = {
      status: 'ACTIVE',
      inferenceProfileId: modelKey,
      models: [{ modelArn: `arn:aws:bedrock:us-east-1::foundation-model/${base.modelId}` }]
    };
    replies.push(
      Response.json({ modelSummaries: [
        base,
        { ...base, modelId: 'direct', inferenceTypesSupported: ['ON_DEMAND'] },
        { ...base, modelId: 'embedding', outputModalities: ['EMBEDDING'], inferenceTypesSupported: ['ON_DEMAND'] }
      ] }),
      Response.json({ inferenceProfileSummaries: [{ ...profile, status: 'INACTIVE' }], nextToken: 'a+b' }),
      Response.json({ inferenceProfileSummaries: [profile] })
    );
    const models = await listBedrockModels(region, transport);
    expect(models.map(m => m.id)).toEqual(['direct', modelKey]);
    expect(models[1].capabilities.image).toBe(true);
    expect(requests[0].url).toBe('https://bedrock.us-east-1.amazonaws.com/foundation-models');
    expect(new URL(requests[2].url).searchParams.get('nextToken')).toBe('a+b');
    expect(bedrockSettings({}, { region, models }).config.models).toEqual(models);
    expect(bedrockSettings({ config: { region: 'us-west-2' } }, { region, models }).config.models).toEqual([]);
  });
});
