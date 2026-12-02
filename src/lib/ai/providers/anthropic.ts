import { AiError, type ChatMessage } from '../types';
import { MAX_OUTPUT_TOKENS } from '../defaults';
import {
  mergeConsecutive,
  providerHttpError,
  toNetworkError,
  type ProviderArgs,
} from './shared';

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const MAX_TOOL_ROUNDS = 4;

interface AnthropicBlock {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
}

interface AnthropicResponse {
  stop_reason?: string;
  content?: AnthropicBlock[];
}

type AnthropicApiMessage = {
  role: 'user' | 'assistant';
  content: string | AnthropicBlock[] | Array<Record<string, unknown>>;
};

/**
 * Anthropic's Messages API requires strictly alternating roles that
 * begin with `user`. Merge consecutive turns, then drop any leading
 * assistant turns (an agent greeting before the customer said anything)
 * so the transcript always starts on the customer. Guarantees a valid,
 * non-empty payload.
 */
function normalizeForAnthropic(messages: ChatMessage[]): ChatMessage[] {
  const merged = mergeConsecutive(messages);
  while (merged.length > 0 && merged[0].role === 'assistant') {
    merged.shift();
  }
  if (merged.length === 0) {
    return [
      { role: 'user', content: '(The customer has not sent a message yet.)' },
    ];
  }
  return merged;
}

/**
 * Call Anthropic's Messages endpoint with the caller's own key.
 * Supports multi-turn tool-use when `tools` and `onToolCall` are supplied.
 * Returns the raw assistant text (handoff parsing happens in `generateReply`).
 */
export async function generateAnthropic(args: ProviderArgs): Promise<string> {
  const { apiKey, model, systemPrompt, messages, timeoutMs, tools, onToolCall } =
    args;

  const hasTools = Boolean(tools && tools.length > 0 && onToolCall);
  const anthropicTools = hasTools
    ? tools!.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema,
      }))
    : undefined;

  const conversation: AnthropicApiMessage[] = normalizeForAnthropic(messages);
  const rounds = hasTools ? MAX_TOOL_ROUNDS + 1 : 1;

  for (let round = 0; round < rounds; round++) {
    let res: Response;
    try {
      res = await fetch(ANTHROPIC_URL, {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          system: systemPrompt,
          max_tokens: MAX_OUTPUT_TOKENS,
          messages: conversation,
          ...(anthropicTools ? { tools: anthropicTools } : {}),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw toNetworkError(err);
    }

    if (!res.ok) {
      throw await providerHttpError('Anthropic', res);
    }

    const data = (await res
      .json()
      .catch(() => null)) as AnthropicResponse | null;
    const blocks = data?.content ?? [];
    const toolUses = hasTools
      ? blocks.filter(
          (b) =>
            b.type === 'tool_use' &&
            typeof b.id === 'string' &&
            typeof b.name === 'string'
        )
      : [];

    if (toolUses.length > 0 && round < MAX_TOOL_ROUNDS && onToolCall) {
      conversation.push({ role: 'assistant', content: blocks });
      const toolResults: Array<Record<string, unknown>> = [];
      for (const tu of toolUses) {
        let output: string;
        try {
          output = await onToolCall({
            id: tu.id!,
            name: tu.name!,
            input:
              tu.input && typeof tu.input === 'object'
                ? tu.input
                : {},
          });
        } catch (toolErr) {
          output = JSON.stringify({
            error:
              toolErr instanceof Error
                ? toolErr.message
                : 'Tool execution failed',
          });
        }
        toolResults.push({
          type: 'tool_result',
          tool_use_id: tu.id!,
          content: output,
        });
      }
      conversation.push({ role: 'user', content: toolResults });
      continue;
    }

    const text = blocks
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('')
      .trim();
    if (!text) {
      throw new AiError('Anthropic returned an empty response.', {
        code: 'empty_response',
      });
    }
    return text;
  }

  throw new AiError('Anthropic exceeded maximum tool-use rounds.', {
    code: 'empty_response',
  });
}
