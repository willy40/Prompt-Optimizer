// Requests of MCP servers for user input (MCP elicitation). Everything in them is untrusted.
// Schema: https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation

import { randomUUID } from 'node:crypto';
import type { ElicitationRequest, OnElicitation } from '@anthropic-ai/claude-agent-sdk';
import { checkField, MAX_FIELDS, MAX_OPTIONS } from '../shared/elicitation';
import { externalLink } from '../shared/externalUrl';
import type { Elicitation, ElicitationField, ElicitationReply, PermissionBroker } from '../types';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const clip = (value: unknown, max: number): string =>
  typeof value !== 'string' ? '' : value.length > max ? `${value.slice(0, max)}…` : value;

const count = (value: unknown) => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : undefined);
const finite = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

const FORMATS = ['email', 'uri', 'date', 'date-time'] as const;

/** Values are sent back to the server, so they are never shortened. */
function options(entries: [unknown, unknown][]): ElicitationField['options'] {
  if (!entries.length || entries.length > MAX_OPTIONS) return undefined;
  const parsed = [];
  for (const [value, label] of entries) {
    if (typeof value !== 'string' || !value || value.length > 2000) return undefined;
    parsed.push({ value, label: clip(label, 500) || clip(value, 500) });
  }
  return new Set(parsed.map((option) => option.value)).size === parsed.length ? parsed : undefined;
}

/** `enum` (with the older `enumNames`), or `oneOf`/`anyOf` of `const` and `title`. */
function choices(schema: Record<string, unknown>): ElicitationField['options'] {
  const { enum: values, enumNames, oneOf, anyOf } = schema;
  if (Array.isArray(values)) {
    return options(values.map((value, i) => [value, Array.isArray(enumNames) ? enumNames[i] : undefined]));
  }
  const titled = oneOf ?? anyOf;
  if (!Array.isArray(titled) || !titled.every(isRecord)) return undefined;
  return options(titled.map((entry) => [entry.const, entry.title]));
}

const hasChoices = (schema: Record<string, unknown>) => ['enum', 'oneOf', 'anyOf'].some((key) => key in schema);

const defined = (bounds: Record<string, number | undefined>) =>
  Object.fromEntries(Object.entries(bounds).filter(([, value]) => value !== undefined));

/** The kind and constraints of one property, or undefined when it cannot be shown. */
function shape(schema: Record<string, unknown>): Partial<ElicitationField> | undefined {
  switch (schema.type) {
    case 'string': {
      if (hasChoices(schema)) {
        const list = choices(schema);
        return list && { kind: 'choice', options: list };
      }
      const format = FORMATS.find((item) => item === schema.format);
      // `pattern` is left to the server: a hostile expression could freeze the panel.
      return {
        kind: 'string',
        ...(format ? { format } : {}),
        ...defined({ minLength: count(schema.minLength), maxLength: count(schema.maxLength) }),
      };
    }
    case 'number':
    case 'integer':
      if (hasChoices(schema)) return undefined;
      return { kind: schema.type, ...defined({ minimum: finite(schema.minimum), maximum: finite(schema.maximum) }) };
    case 'boolean':
      return hasChoices(schema) ? undefined : { kind: 'boolean' };
    case 'array': {
      const list = isRecord(schema.items) ? choices(schema.items) : undefined;
      const bounds = defined({ minItems: count(schema.minItems), maxItems: count(schema.maxItems) });
      return list && { kind: 'multi', options: list, ...bounds };
    }
    default:
      return undefined;
  }
}

/** A default that the field itself would not accept is left out. */
function initialValue(field: ElicitationField, value: unknown): ElicitationField['default'] {
  if (value === undefined) return undefined;
  const numeric = field.kind === 'number' || field.kind === 'integer';
  if (numeric && typeof value !== 'number') return undefined;
  return checkField(field, numeric ? String(value) : value).value;
}

/** The fields of a flat object schema, or undefined when any of it cannot be shown. */
export function parseSchema(schema: unknown): ElicitationField[] | undefined {
  if (!isRecord(schema) || (schema.type !== undefined && schema.type !== 'object')) return undefined;
  const { properties, required = [] } = schema;
  if (!isRecord(properties) || !Array.isArray(required)) return undefined;
  const names = Object.keys(properties);
  if (names.length > MAX_FIELDS) return undefined;
  if (!required.every((name) => typeof name === 'string' && names.includes(name))) return undefined;
  const fields: ElicitationField[] = [];
  for (const name of names) {
    const property = properties[name];
    if (!name || name.length > 200 || !isRecord(property)) return undefined;
    const constraints = shape(property);
    if (!constraints) return undefined;
    const description = clip(property.description, 2000);
    const field = {
      name,
      title: clip(property.title, 300) || name,
      ...(description ? { description } : {}),
      required: required.includes(name),
      ...constraints,
    } as ElicitationField;
    const initial = initialValue(field, property.default);
    fields.push(initial === undefined ? field : { ...field, default: initial });
  }
  return fields;
}

export function toElicitation(request: ElicitationRequest): Elicitation {
  const title = clip(request.title, 300);
  const displayName = clip(request.displayName, 300);
  const description = clip(request.description, 2000);
  const common = {
    id: randomUUID(),
    server: clip(request.serverName, 200),
    message: clip(request.message, 20_000),
    ...(title ? { title } : {}),
    ...(displayName ? { displayName } : {}),
    ...(description ? { description } : {}),
  };
  if (request.mode === 'url') {
    const link = externalLink(request.url ?? '');
    return { ...common, mode: 'url', url: clip(request.url, 8000), ...(link ? { link } : {}) };
  }
  const fields = parseSchema(request.requestedSchema);
  return { ...common, mode: 'form', ...(fields ? { fields } : {}) };
}

/** `session` aborts when the query that asked is torn down. */
export function createOnElicitation(
  broker: PermissionBroker,
  session: AbortSignal,
  onUrlRequest: (key: string) => void,
): OnElicitation {
  return async (request, options) => {
    const signal = AbortSignal.any([options.signal, session]);
    if (signal.aborted) return { action: 'cancel' };
    if (!broker.elicit) return { action: 'decline' };
    if (request.mode === 'url' && request.elicitationId) {
      onUrlRequest(`${request.serverName}\0${request.elicitationId}`);
    }
    let reply: ElicitationReply;
    try {
      reply = await broker.elicit(toElicitation(request), signal);
    } catch {
      return { action: 'cancel' };
    }
    return signal.aborted ? { action: 'cancel' } : reply;
  };
}
