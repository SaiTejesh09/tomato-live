import test from 'node:test';
import assert from 'node:assert/strict';
import { createSelector } from '../src/gemini.js';
const logger = { warn: () => {} };
const reply = (name: string, args: Record<string, unknown> = {}) =>
  Response.json({
    candidates: [{ content: { parts: [{ functionCall: { name, args } }] } }],
  });
test('Gemini sees only keywords, selects a registered tool and never controls the order ID', async () => {
  let n = 0;
  const select = createSelector('private', 'gemini-test', logger, async (url, init) => {
    n++;
    assert.ok(!String(url).includes('private'));
    const body = JSON.parse(String(init?.body));
    assert.equal(body.contents[0].parts[0].text, 'why is my order late');
    assert.equal(body.toolConfig.functionCallingConfig.mode, 'ANY');
    return reply('explainDelay');
  });
  assert.deepEqual(
    await select('Why is my order late? Contact Julia 555-0100 abc@sample.com', 'track'),
    { name: 'explainDelay', provider: 'gemini' },
  );
  assert.equal((await select('Why is my order late?', 'track')).name, 'explainDelay');
  assert.equal(n, 1);
});
test('unknown tools, injected arguments, quota failures and network failures use local tools', async () => {
  const cases: (typeof fetch)[] = [
    async () => reply('cancelOrder'),
    async () => reply('trackOrder', { order_id: 'other' }),
    async () => new Response('', { status: 429 }),
    async () => {
      throw Error('timeout');
    },
  ];
  for (const mock of cases) {
    const select = createSelector('secret', 'gemini-test', logger, mock);
    assert.deepEqual(await select('Why late?', 'delay'), { name: 'explainDelay', provider: 'local' });
  }
});
