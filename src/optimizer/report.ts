// What the user sees when a request fails: what was called, and never a key.

const MAX_DETAIL_LENGTH = 300;

/** Query parameters of an address that can hold a key. */
const SECRET_PARAMETER = /key|token|sig|secret|auth|code|password/i;

export interface Target {
  /** Lines naming the address, the model and where the address came from. */
  lines: string;
  /** Text of the service or of the runtime, on one line, without keys, shortened. */
  clean(text: string): string;
}

/** `url` is the parsed endpoint. */
export function describeTarget(url: URL, apiKey: string, model: string, source: string): Target {
  const secrets = [apiKey, decode(url.username), decode(url.password)];
  for (const [name, value] of url.searchParams) if (SECRET_PARAMETER.test(name)) secrets.push(value);
  const redact = (text: string) => secrets.reduce(redactOne, text);
  return {
    // Scheme, host and path only: the rest of an address can hold a key.
    lines: `Adres: ${redact(`${url.protocol}//${url.host}${url.pathname}`)}\nModel/deployment: ${redact(model)}\nŹródło adresu: ${source}`,
    // Redacted before shortening, so that no part of an echoed key survives the cut.
    clean: (text) => truncate(redact(stripAddresses(text)).replace(/\s+/g, ' ').trim()),
  };
}

export const unusableAddress = (model: string, source: string) =>
  // Not quoted: what cannot be parsed cannot be cleaned, and may be a key pasted in the wrong place.
  `Nieprawidłowy adres usługi optymalizacji: to nie jest adres URL http ani https.\nModel/deployment: ${model}\nŹródło adresu: ${source}`;

/** The service's own words about a failed request. */
export function serviceMessage(body: string): string {
  if (isMarkup(body)) return 'usługa zwróciła stronę HTML zamiast odpowiedzi API';
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return body;
  }
  // Google wraps the error in an array.
  const item: unknown = Array.isArray(data) ? data[0] : data;
  const error = property(item, 'error');
  const message = [property(error, 'message'), error, property(item, 'message')].find((value) => typeof value === 'string');
  return typeof message === 'string' ? message : body;
}

export const isMarkup = (body: string) => /^\s*<(!doctype|!--|\?xml|html|head|body)\b/i.test(body);

export function statusHint(status: number): string | undefined {
  if (status === 400) return 'Usługa odrzuciła żądanie: sprawdź nazwę modelu/deploymentu i czy adres obsługuje chat completions.';
  if (status === 401 || status === 403) return 'Sprawdź klucz API i uprawnienia dostępu.';
  if (status === 404) {
    return 'Sprawdź ścieżkę adresu (wymagany jest pełny adres chat completions) oraz nazwę modelu/deploymentu.';
  }
  if (status === 429) return 'Przekroczony limit zapytań lub limit konta. Spróbuj później.';
  if (status >= 500) return 'Problem po stronie usługi. Spróbuj ponownie później.';
  return undefined;
}

export function connectionHint(detail: string): string | undefined {
  if (/ENOTFOUND|EAI_AGAIN/.test(detail)) return 'Nie znaleziono hosta: sprawdź adres i połączenie z siecią.';
  if (/ECONNREFUSED/.test(detail)) return 'Host odrzucił połączenie: sprawdź adres i port.';
  if (/redirect/i.test(detail)) return 'Usługa przekierowuje pod inny adres, czego rozszerzenie nie robi: podaj adres docelowy.';
  return undefined;
}

export const truncate = (text: string) =>
  text.length > MAX_DETAIL_LENGTH ? `${text.slice(0, MAX_DETAIL_LENGTH)}…` : text;

/** Also as it looks in a URL or in JSON. */
function redactOne(text: string, secret: string): string {
  if (secret === '') return text;
  const json = JSON.stringify(secret).slice(1, -1);
  const forms = [secret, encodeURIComponent(secret), encodeURI(secret), json, json.replaceAll('/', '\\/')];
  // Hosts are lowercased, and so may percent escapes be.
  const pattern = new Set(forms.map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  return text.replace(new RegExp([...pattern].join('|'), 'gi'), '***');
}

/** Removes the userinfo, query and fragment of every address in a text. */
const stripAddresses = (text: string) =>
  text.replace(/(https?:\/\/)(?:[^\s/?#"'<>]*@)?([^\s?#"'<>]*)(?:[?#][^\s"'<>]*)?/gi, '$1$2');

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

export function property(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;
}
