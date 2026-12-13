import assert from 'node:assert/strict';
import { chatCompletion, listModels } from '../../src/server/services/aiProvider.ts';

const config = {
  provider: 'anthropic' as const,
  apiKey: 'test-key',
  modelName: 'claude-sonnet-test',
};

async function main() {
  const originalFetch = globalThis.fetch;
  try {
    let request: { url: string; init?: RequestInit } | undefined;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      request = { url: String(url), init };
      return new Response(
        JSON.stringify({
          id: 'msg_test',
          model: 'claude-sonnet-test',
          content: [{ type: 'text', text: 'Verified response.' }],
          usage: { input_tokens: 12, output_tokens: 7 },
        }),
        { status: 200, headers: { 'request-id': 'req_test' } }
      );
    }) as typeof fetch;

    const response = await chatCompletion(
      config,
      [
        { role: 'system', content: 'Use authoritative records only.' },
        { role: 'user', content: 'Read this document.', images: ['data:image/png;base64,aW1hZ2U='] },
      ],
      { maxOutputTokens: 321 }
    );

    assert.equal(request?.url, 'https://api.anthropic.com/v1/messages');
    assert.equal((request?.init?.headers as Record<string, string>)['x-api-key'], 'test-key');
    const body = JSON.parse(String(request?.init?.body));
    assert.equal(body.system, 'Use authoritative records only.');
    assert.equal(body.max_tokens, 321);
    assert.equal(body.messages[0].content[1].type, 'image');
    assert.equal(body.messages[0].content[1].source.media_type, 'image/png');
    assert.equal(response.content, 'Verified response.');
    assert.deepEqual(response.usage, { promptTokens: 12, completionTokens: 7, totalTokens: 19 });
    assert.equal(response.requestId, 'req_test');

    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      request = { url: String(url), init };
      return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-test', display_name: 'Claude Sonnet Test' }] }), { status: 200 });
    }) as typeof fetch;
    const models = await listModels(config);
    assert.equal(request?.url, 'https://api.anthropic.com/v1/models');
    assert.deepEqual(models, [{ id: 'claude-sonnet-test', name: 'Claude Sonnet Test', provider: 'anthropic' }]);

    console.log('Anthropic native provider adapter: PASS');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
