import { AiError } from '../types';
import { MAX_OUTPUT_TOKENS } from '../defaults';
import {
  mergeConsecutive,
  providerHttpError,
  toNetworkError,
  type ProviderArgs,
} from './shared';

const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';
const MAX_TOOL_ROUNDS = 4;

interface OpenAiToolCall {
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

interface OpenAiResponse {
  choices?: {
    message?: {
      content?: string | null;
      tool_calls?: OpenAiToolCall[];
    };
  }[];
}

/**
 * Call OpenAI's Chat Completions endpoint with the caller's own key.
 * Supports multi-turn function calling when `tools` and `onToolCall` are supplied.
 * Returns the raw assistant text (handoff parsing happens in `generateReply`).
 */
export async function generateOpenAi(args: ProviderArgs): Promise<string> {
  const { apiKey, model, systemPrompt, messages, timeoutMs, tools, onToolCall } =
    args;

  const hasTools = Boolean(tools && tools.length > 0 && onToolCall);
  const openAiTools = hasTools
    ? tools!.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.inputSchema,
        },
      }))
    : undefined;

  const conversation: Array<Record<string, unknown>> = [
    { role: 'system', content: systemPrompt },
    ...mergeConsecutive(messages),
  ];

  const rounds = hasTools ? MAX_TOOL_ROUNDS + 1 : 1;

  for (let round = 0; round < rounds; round++) {
    let res: Response;
    try {
      res = await fetch(OPENAI_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          messages: conversation,
          max_completion_tokens: MAX_OUTPUT_TOKENS,
          ...(openAiTools ? { tools: openAiTools } : {}),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw toNetworkError(err);
    }

    if (!res.ok) {
      throw await providerHttpError('OpenAI', res);
    }

    const data = (await res.json().catch(() => null)) as OpenAiResponse | null;
    const msg = data?.choices?.[0]?.message;
    const toolCalls = hasTools ? (msg?.tool_calls ?? []) : [];

    if (toolCalls.length > 0 && round < MAX_TOOL_ROUNDS && onToolCall) {
      conversation.push({
        role: 'assistant',
        content: msg?.content ?? null,
        tool_calls: toolCalls,
      });

      for (const tc of toolCalls) {
        const name = tc.function?.name;
        const id = tc.id;
        if (!name || !id) continue;
        let parsedInput: Record<string, unknown> = {};
        if (typeof tc.function?.arguments === 'string') {
          try {
            const parsed = JSON.parse(tc.function.arguments);
            if (parsed && typeof parsed === 'object') {
              parsedInput = parsed as Record<string, unknown>;
            }
          } catch {
            // Keep empty object if malformed arguments JSON
          }
        }
        let output: string;
        try {
          output = await onToolCall({ id, name, input: parsedInput });
        } catch (toolErr) {
          output = JSON.stringify({
            error:
              toolErr instanceof Error
                ? toolErr.message
                : 'Tool execution failed',
          });
        }
        conversation.push({
          role: 'tool',
          tool_call_id: id,
          content: output,
        });
      }
      continue;
    }

    const text = msg?.content;
    if (!text || typeof text !== 'string' || !text.trim()) {
      throw new AiError('OpenAI returned an empty response.', {
        code: 'empty_response',
      });
    }
    return text;
  }

  throw new AiError('OpenAI exceeded maximum tool-use rounds.', {
    code: 'empty_response',
  });
}
