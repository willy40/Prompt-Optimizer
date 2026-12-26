import { OptimizerError } from './errors';

const MAX_DETAIL_LENGTH = 200;

export interface AzureRequest {
  endpoint: string;
  apiKey: string;
  deployment: string;
  systemPrompt: string;
  userPrompt: string;
  signal: AbortSignal;
}

/** Returns the rewritten prompt, without <user_prompt> tags and trimmed. */
export async function requestRewrite(fetchFn: typeof globalThis.fetch, request: AzureRequest): Promise<string> {
  const response = await fetchFn(request.endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'api-key': request.apiKey,
      Authorization: `Bearer ${request.apiKey}`,
    },
    body: JSON.stringify({
      model: request.deployment,
      messages: [
        { role: 'system', content: request.systemPrompt },
        { role: 'user', content: `<user_prompt>\n${request.userPrompt}\n</user_prompt>` },
      ],
    }),
    // A redirect would carry the `api-key` header to another host.
    redirect: 'error',
    signal: request.signal,
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    // Redact before truncating, so that no part of an echoed key survives the cut.
    const detail = truncate(redact(body, request.apiKey).replace(/\s+/g, ' ').trim());
    throw new OptimizerError(`Błąd Azure OpenAI (HTTP ${response.status})${detail ? `: ${detail}` : '.'}`);
  }

  const body = await response.text();
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    throw new OptimizerError('Azure OpenAI zwróciło niepoprawny JSON.');
  }

  // A cut or filtered reply may still carry text, which must not be sent.
  const finishReason = property(firstChoice(data), 'finish_reason');
  if (finishReason === 'length') {
    throw new OptimizerError('Azure OpenAI zwróciło uciętą odpowiedź (przekroczony limit długości).');
  }
  if (finishReason === 'content_filter') {
    throw new OptimizerError('Odpowiedź Azure OpenAI została zablokowana przez filtr treści.');
  }

  const text = replyContent(data)
    .replace(/<\/?user_prompt\b[^>]*>/gi, '')
    .trim();
  if (text === '') throw new OptimizerError('Azure OpenAI zwróciło pustą odpowiedź.');
  return text;
}

export function redact(text: string, secret: string): string {
  return secret === '' ? text : text.replaceAll(secret, '***');
}

export function truncate(text: string): string {
  return text.length > MAX_DETAIL_LENGTH ? `${text.slice(0, MAX_DETAIL_LENGTH)}…` : text;
}

function replyContent(data: unknown): string {
  const content = property(property(firstChoice(data), 'message'), 'content');
  if (typeof content === 'string') return content;
  // `null` content is how a filtered or refused reply looks.
  if (content === null) return '';
  throw new OptimizerError('Azure OpenAI zwróciło odpowiedź w nieoczekiwanym formacie.');
}

function firstChoice(data: unknown): unknown {
  const choices = property(data, 'choices');
  return Array.isArray(choices) ? choices[0] : undefined;
}

function property(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;
}
