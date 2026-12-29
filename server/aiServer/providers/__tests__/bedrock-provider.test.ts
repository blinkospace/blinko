import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { generateText } from 'ai';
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
      return source.pipeThrough(completeBedrockTurn()).getReader().read();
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
