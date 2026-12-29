import { createAmazonBedrock } from '@ai-sdk/amazon-bedrock';
import type { LanguageModelV1StreamPart } from '@ai-sdk/provider';
import { wrapLanguageModel } from 'ai';
import { AwsClient } from 'aws4fetch';
import { inferModelCapabilities } from '@shared/lib/modelTemplates';

function validateRegion(region: unknown): asserts region is string {
  if (typeof region !== 'string' || !/^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region)) {
    throw new Error('Enter an AWS region such as us-east-1');
  }
}

// Provider settings are visible to administrators. Only persist the selected
// region and a catalog fetched by this server for that same region.
export function bedrockSettings(input: { apiKey?: string; baseURL?: string; config?: any }, previous?: any) {
  if (input.apiKey || input.baseURL) {
    throw new Error('Bedrock uses server AWS credentials and a regional endpoint');
  }
  const region = input.config === undefined ? previous?.region : input.config?.region;
  validateRegion(region);
  const models = previous?.region === region && Array.isArray(previous.models) ? previous.models : [];
  return { provider: 'bedrock', apiKey: '', baseURL: '', config: { region, models } };
}

function credentials(region: string | undefined) {
  validateRegion(region);
  if (process.env.BLINKO_BEDROCK_ENABLED !== 'true') {
    throw new Error('The server operator must set BLINKO_BEDROCK_ENABLED=true to enable Bedrock');
  }
  const { AWS_ACCESS_KEY_ID: accessKeyId, AWS_SECRET_ACCESS_KEY: secretAccessKey, AWS_SESSION_TOKEN: sessionToken } = process.env;
  if (!accessKeyId || !secretAccessKey) {
    throw new Error('Configure AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY on the server');
  }
  return { region, accessKeyId, secretAccessKey, sessionToken };
}

export function bedrockLanguageModel(modelId: string, region: string | undefined, request: typeof fetch = fetch) {
  if (!modelId.trim()) throw new Error('Enter a Bedrock model or inference profile ID');
  const model = createAmazonBedrock({
    ...credentials(region),
    fetch: ((url: RequestInfo | URL, options?: RequestInit) =>
      request(url, { ...options, redirect: 'error' })) as typeof fetch
  }).languageModel(modelId.trim());
  return wrapLanguageModel({
    model,
    middleware: {
      async wrapStream({ doStream }) {
        const result = await doStream();
        return { ...result, stream: result.stream.pipeThrough(completeBedrockTurn()) };
      }
    }
  });
}

// The AI SDK emits a finish part even on EOF. Missing messageStop leaves
// the reason unknown and missing metadata leaves the token counts as NaN.
export function completeBedrockTurn() {
  const calls: LanguageModelV1StreamPart[] = [];
  return new TransformStream<LanguageModelV1StreamPart, LanguageModelV1StreamPart>({
    transform(part, controller) {
      if (part.type === 'error') throw part.error;
      if (part.type === 'tool-call') {
        calls.push(part);
        return;
      }
      if (part.type === 'finish') {
        if (part.finishReason === 'unknown' || part.finishReason === 'error' ||
          !Number.isFinite(part.usage.promptTokens) || !Number.isFinite(part.usage.completionTokens)) {
          throw new Error('Incomplete Bedrock Converse stream');
        }
        if ((part.finishReason === 'tool-calls') !== (calls.length > 0)) {
          throw new Error('Incomplete Bedrock tool call');
        }
        for (const call of calls) controller.enqueue(call);
      }
      controller.enqueue(part);
    }
  });
}

interface FoundationModel {
  modelId: string;
  inputModalities: string[];
  outputModalities: string[];
  responseStreamingSupported: boolean;
  modelLifecycle: { status: string };
  inferenceTypesSupported: string[];
}

interface InferenceProfile {
  inferenceProfileId: string;
  status: string;
  models: { modelArn: string }[];
}

// List candidates only. Model access is verified by the separate connection test.
export async function listBedrockModels(region: string | undefined, request: typeof fetch) {
  const client = new AwsClient({ ...credentials(region), service: 'bedrock' });
  const base = `https://bedrock.${region}.amazonaws.com`;
  const read = async <T>(path: string): Promise<T> => {
    const signed = await client.sign(`${base}/${path}`);
    const response = await request(signed.url, {
      headers: signed.headers,
      redirect: 'error',
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) {
      throw new Error(`Bedrock model listing failed (HTTP ${response.status}). Check list permissions or enter a model ID manually.`);
    }
    return response.json() as Promise<T>;
  };

  const { modelSummaries } = await read<{ modelSummaries: FoundationModel[] }>('foundation-models');
  const chat = new Map(modelSummaries
    .filter(m => m.modelLifecycle.status === 'ACTIVE' && m.responseStreamingSupported &&
      m.inputModalities.includes('TEXT') && m.outputModalities.includes('TEXT'))
    .map(m => [m.modelId, m]));
  const entries = new Map<string, FoundationModel>();
  for (const [id, model] of chat) {
    if (model.inferenceTypesSupported.includes('ON_DEMAND')) entries.set(id, model);
  }

  let token: string | undefined;
  do {
    const page = await read<{ inferenceProfileSummaries: InferenceProfile[]; nextToken?: string }>(
      token ? `inference-profiles?nextToken=${encodeURIComponent(token)}` : 'inference-profiles'
    );
    for (const profile of page.inferenceProfileSummaries) {
      if (profile.status !== 'ACTIVE') continue;
      const model = chat.get(profile.models[0]?.modelArn.split('/').pop() || '');
      if (model) entries.set(profile.inferenceProfileId, model);
    }
    token = page.nextToken;
  } while (token);

  return [...entries].map(([id, model]) => ({
    id,
    name: id,
    capabilities: {
      ...inferModelCapabilities(model.modelId),
      inference: true,
      image: model.inputModalities.includes('IMAGE')
    }
  }));
}
