import { OptimizerError } from './errors';
import { isMarkup, property, serviceMessage, statusHint, type Target } from './report';

export interface AzureRequest {
  endpoint: string;
  apiKey: string;
  deployment: string;
  systemPrompt: string;
  userPrompt: string;
  signal: AbortSignal;
  /** For errors. */
  target: Target;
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

  const { target } = request;
  const failure = (...lines: (string | undefined)[]) =>
    new OptimizerError([...lines, target.lines].filter(Boolean).join('\n'));

  if (!response.ok) {
    const detail = target.clean(serviceMessage(await response.text().catch(() => '')));
    const head = `Błąd usługi optymalizacji (HTTP ${response.status})`;
    throw failure(detail ? `${head}: ${detail}` : `${head}.`, statusHint(response.status));
  }

  const body = await response.text();
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    const page = isMarkup(body) ? ' (stronę HTML)' : '';
    throw failure(`Usługa zwróciła niepoprawny JSON${page}.`);
  }

  // A cut or filtered reply may still carry text, which must not be sent.
  const finishReason = property(firstChoice(data), 'finish_reason');
  if (finishReason === 'length') {
    throw failure('Usługa zwróciła uciętą odpowiedź (przekroczony limit długości).');
  }
  if (finishReason === 'content_filter') {
    throw failure('Odpowiedź usługi została zablokowana przez filtr treści.');
  }

  const content = property(property(firstChoice(data), 'message'), 'content');
  // `null` content is how a filtered or refused reply looks.
  if (typeof content !== 'string' && content !== null) {
    throw failure('Usługa zwróciła odpowiedź w nieoczekiwanym formacie.');
  }
  const text = (content ?? '').replace(/<\/?user_prompt\b[^>]*>/gi, '').trim();
  if (text === '') throw failure('Usługa zwróciła pustą odpowiedź.');
  return text;
}

function firstChoice(data: unknown): unknown {
  const choices = property(data, 'choices');
  return Array.isArray(choices) ? choices[0] : undefined;
}
