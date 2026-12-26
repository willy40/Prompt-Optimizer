// Validation of an MCP form, the same in the view and in the host. Messages never quote the value.

import type { ElicitationField, ElicitationValue } from '../types';

export const MAX_FIELDS = 50;
export const MAX_OPTIONS = 200;
export const MAX_VALUE_LENGTH = 10_000;

/** `value` is undefined for a field that is left out. */
export type Checked = { value?: ElicitationValue; error?: undefined } | { value?: undefined; error: string };

const REQUIRED: Checked = { error: 'Pole wymagane.' };
const FORBIDDEN: Checked = { error: 'Niedozwolona wartość.' };
const NUMBER = /^[+-]?(\d+([.,]\d*)?|[.,]\d+)([eE][+-]?\d+)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})[Tt ]([01]\d|2[0-3]):[0-5]\d:([0-5]\d|60)(\.\d+)?([Zz]|[+-]([01]\d|2[0-3]):[0-5]\d)$/;

function isDate(text: string): boolean {
  if (!DATE.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}

const FORMATS: Record<NonNullable<ElicitationField['format']>, { test(text: string): boolean; error: string }> = {
  email: { test: (text) => /^[^\s@]+@[^\s@]+$/.test(text), error: 'Podaj adres e-mail.' },
  uri: {
    test: (text) => {
      try {
        return !/\s/.test(text) && Boolean(new URL(text));
      } catch {
        return false;
      }
    },
    error: 'Podaj pełny adres URI, np. https://example.com.',
  },
  date: { test: isDate, error: 'Podaj datę jako RRRR-MM-DD.' },
  'date-time': {
    test: (text) => isDate(DATE_TIME.exec(text)?.[1] ?? ''),
    error: 'Podaj datę i czas ze strefą, np. 2026-01-31T14:30:00+01:00.',
  },
};

function checkText(field: ElicitationField, raw: string): Checked {
  const { format, minLength, maxLength } = field;
  const text = format ? raw.trim() : raw;
  if (raw.length > MAX_VALUE_LENGTH) return { error: 'Tekst jest za długi.' };
  // Code points, as JSON Schema counts.
  const length = [...text].length;
  if (minLength !== undefined && length < minLength) return { error: `Minimalna liczba znaków: ${minLength}.` };
  if (maxLength !== undefined && length > maxLength) return { error: `Maksymalna liczba znaków: ${maxLength}.` };
  if (format && !FORMATS[format].test(text)) return { error: FORMATS[format].error };
  return { value: text };
}

function checkNumber({ kind, minimum, maximum }: ElicitationField, raw: string): Checked {
  const text = raw.trim();
  const value = NUMBER.test(text) ? Number(text.replace(',', '.')) : Number.NaN;
  if (!Number.isFinite(value)) return { error: 'Podaj liczbę.' };
  if (kind === 'integer' && !Number.isSafeInteger(value)) return { error: 'Podaj liczbę całkowitą.' };
  if (minimum !== undefined && value < minimum) return { error: `Najmniejsza wartość: ${minimum}.` };
  if (maximum !== undefined && value > maximum) return { error: `Największa wartość: ${maximum}.` };
  return { value };
}

function checkMany({ required, options = [], minItems, maxItems }: ElicitationField, raw: unknown[]): Checked {
  const known = options.map((option) => option.value);
  if (!raw.every((value) => known.includes(value as string))) return FORBIDDEN;
  // In the order the server listed them.
  const value = known.filter((item) => raw.includes(item));
  if (!value.length) {
    if (!required) return {};
    if (minItems !== 0) return REQUIRED;
  }
  if (minItems !== undefined && value.length < minItems) return { error: `Wybierz co najmniej: ${minItems}.` };
  if (maxItems !== undefined && value.length > maxItems) return { error: `Wybierz najwyżej: ${maxItems}.` };
  return { value };
}

/** Turns what the form holds into the value to send. */
export function checkField(field: ElicitationField, raw: unknown): Checked {
  const { kind, required } = field;
  if (kind === 'multi') {
    if (raw !== undefined && !Array.isArray(raw)) return FORBIDDEN;
    return checkMany(field, raw ?? []);
  }
  if (kind === 'boolean') {
    if (raw === undefined) return required ? { value: false } : {};
    return typeof raw === 'boolean' ? { value: raw } : FORBIDDEN;
  }
  if (raw === undefined) return required ? REQUIRED : {};
  if (typeof raw !== 'string') return FORBIDDEN;
  if (kind === 'choice') {
    if (field.options?.some((option) => option.value === raw)) return { value: raw };
    // The "no choice" radio of an optional field.
    if (raw === '') return required ? REQUIRED : {};
    return FORBIDDEN;
  }
  if (!raw.trim()) return required ? REQUIRED : {};
  return kind === 'string' ? checkText(field, raw) : checkNumber(field, raw);
}
