import type { SDKAssistantMessageError, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';

const ASSISTANT_ERRORS: Record<SDKAssistantMessageError, string> = {
  authentication_failed: 'Błąd logowania do Claude. Zaloguj się w Claude Code (/login).',
  oauth_org_not_allowed: 'Ta organizacja nie ma dostępu do Claude Code.',
  account_on_hold: 'Konto Claude jest wstrzymane.',
  verification_required: 'Konto Claude wymaga weryfikacji.',
  billing_error: 'Problem z płatnością na koncie Claude.',
  rate_limit: 'Przekroczony limit użycia Claude. Spróbuj później.',
  overloaded: 'Serwery Claude są przeciążone. Spróbuj ponownie.',
  invalid_request: 'Claude odrzucił żądanie jako nieprawidłowe.',
  model_not_found: 'Wybrany model Claude jest niedostępny.',
  server_error: 'Błąd serwera Claude. Spróbuj ponownie.',
  unknown: 'Nieznany błąd Claude.',
  max_output_tokens: 'Odpowiedź przekroczyła limit długości.',
  cloud_credential_error: 'Błąd poświadczeń dostawcy chmurowego.',
};

export function withDetail(message: string, detail: string | undefined): string {
  const trimmed = detail?.trim();
  return trimmed ? `${message} (${trimmed})` : message;
}

export function assistantErrorMessage(error: SDKAssistantMessageError, detail: string): string {
  return withDetail(ASSISTANT_ERRORS[error] ?? ASSISTANT_ERRORS.unknown, detail);
}

export function resultErrorMessage(result: SDKResultMessage): string {
  switch (result.subtype) {
    case 'success':
      return withDetail('Claude zakończył turę błędem.', result.result);
    case 'error_max_turns':
      return 'Osiągnięto maksymalną liczbę kroków w turze.';
    case 'error_max_budget_usd':
      return 'Przekroczono limit kosztów.';
    case 'error_max_structured_output_retries':
      return 'Claude nie zwrócił odpowiedzi w wymaganym formacie.';
    default:
      return withDetail('Błąd podczas wykonywania zadania przez Claude.', result.errors.join('; '));
  }
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
