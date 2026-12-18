import test from 'node:test';
import assert from 'node:assert/strict';

import { AiTutorService } from '../apps/api/dist/study/ai-tutor.service.js';

/**
 * M6-b1：AiTutorService 的底层 Chat 传输已收敛到 AI_BRIDGE。
 * 这里钉死新契约：请求带 jsonMode=true（保证 JSON 结构输出），
 * 且 bridge 返回 null（python 模式 502）时显式失败以触发模板降级。
 */

const logRepository = { create: async () => undefined };

function serviceWith(bridge) {
  return new AiTutorService(logRepository, undefined, bridge);
}

test('completeChat routes through the bridge and requests json mode', async () => {
  const calls = [];
  const bridge = {
    chatCompletions: async (input) => {
      calls.push(input);
      return { content: '{"ok":true}', model: 'bridge-model' };
    },
  };

  const result = await serviceWith(bridge).completeChat([
    { role: 'user', content: 'hi' },
  ]);

  assert.deepEqual(result, { content: '{"ok":true}', model: 'bridge-model' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].jsonMode, true);
});

test('a null bridge completion rejects so the caller can template-fallback', async () => {
  const bridge = { chatCompletions: async () => null };
  await assert.rejects(
    () => serviceWith(bridge).completeChat([{ role: 'user', content: 'hi' }]),
    /no completion/,
  );
});

test('configured reflects whether an AI bridge is present', () => {
  assert.equal(serviceWith({ chatCompletions: async () => null }).configured, true);
  assert.equal(serviceWith(null).configured, false);
});
