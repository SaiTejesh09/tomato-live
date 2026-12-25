import type { FastifyBaseLogger } from 'fastify';

type ToolName = 'trackOrder' | 'explainDelay';
export type Selection = { provider: 'local' | 'gemini'; name: ToolName };
type Candidate = {
  content?: { parts?: { functionCall?: { name?: string; args?: Record<string, unknown> } }[] };
};

// Only support keywords leave the server. Never send free text, actor/order IDs,
// coordinates, JWTs or database results to an external model.
const terms = new Set(
  (
    'where when why what how is has my it order rider courier food ' +
    'delivery deliver delayed delay delays late later early stuck slow still taking long ' +
    'waiting wait missing lost time location reach distance far away arrive arrived arrival ' +
    'eta ready picked up on way track tracking status now yet not restaurant coming'
  ).split(' '),
);
function keywords(question: string) {
  return (question.toLowerCase().match(/[a-z]+/g) ?? [])
    .filter((w) => terms.has(w))
    .slice(0, 24)
    .join(' ');
}
const functions = [
  {
    name: 'trackOrder',
    description: 'Show the authorized order status, delivery ETA and most recent rider location.',
  },
  {
    name: 'explainDelay',
    description:
      'Explain a late delivery, slow preparation, long wait, or missing rider signal from recorded facts.',
  },
];

export function createSelector(
  key: string | undefined,
  model: string,
  log: Pick<FastifyBaseLogger, 'warn'>,
  request = fetch,
) {
  const cache = new Map<string, { name: ToolName; expires: number }>();
  let nextAttempt = 0;
  let inFlight = 0;
  return async (question: string, fallback: 'track' | 'delay'): Promise<Selection> => {
    const local: Selection = {
      provider: 'local',
      name: fallback === 'delay' ? 'explainDelay' : 'trackOrder',
    };
    const input = keywords(question);
    if (!key || !input || !/^gemini-[a-z0-9.-]+$/.test(model)) return local;
    const hit = cache.get(input);
    if (hit && hit.expires > Date.now()) return { provider: 'gemini', name: hit.name };
    if (nextAttempt > Date.now() || inFlight >= 3) return local;
    inFlight++;
    try {
      const res = await request(
        'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent',
        {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(4500),
          headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({
            systemInstruction: {
              parts: [
                {
                  text: 'Select exactly one read-only order support function from the request keywords. Use explainDelay for a delay or its cause. Never supply arguments.',
                },
              ],
            },
            contents: [{ role: 'user', parts: [{ text: input }] }],
            tools: [{ functionDeclarations: functions }],
            toolConfig: { functionCallingConfig: { mode: 'ANY' } },
          }),
        },
      );
      if (!res.ok) {
        await res.body?.cancel();
        nextAttempt = Date.now() + (res.status === 429 ? 60000 : 10000);
        log.warn({ status: res.status }, 'Gemini unavailable, using local intent');
        return local;
      }
      const data = (await res.json()) as { candidates?: Candidate[] };
      const calls =
        data.candidates?.[0]?.content?.parts?.flatMap((part) =>
          part.functionCall ? [part.functionCall] : [],
        ) ?? [];
      const { name, args } = calls[0] ?? {};
      if (
        calls.length !== 1 ||
        (name !== 'trackOrder' && name !== 'explainDelay') ||
        Object.keys(args ?? {}).length
      )
        return local;
      // Cache only a tool selection. Every request still reads the caller's current order.
      if (cache.size >= 128) cache.delete(cache.keys().next().value!);
      cache.set(input, { name, expires: Date.now() + 300000 });
      return { provider: 'gemini', name };
    } catch {
      nextAttempt = Date.now() + 10000;
      log.warn('Gemini timeout or invalid response, using local intent');
      return local;
    } finally {
      inFlight--;
    }
  };
}
