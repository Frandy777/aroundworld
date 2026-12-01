import type { Msg, Seg } from './types';

function groupDigits(digits: string, start: number, end: number): string {
  if (end - start <= 3) return digits.slice(start, end);
  let index = start + ((end - start) % 3 || 3);
  let formatted = digits.slice(start, index);
  for (; index < end; index += 3) formatted += ',' + digits.slice(index, index + 3);
  return formatted;
}

export function money(amount: number): string {
  const prefix = amount < 0 ? '-$' : '$';
  const rounded = Math.abs(Math.round(amount));
  const digits = String(rounded);
  if (digits.length <= 3) return prefix + digits;
  if (rounded < 1e21) return prefix + groupDigits(digits, 0, digits.length);
  // Preserve grouping within the mantissa when String uses exponential notation.
  const decimal = digits.indexOf('.');
  if (decimal === -1) return prefix + digits;
  const exponent = digits.indexOf('e');
  return prefix + digits.slice(0, decimal + 1) + groupDigits(digits, decimal + 1, exponent) + digits.slice(exponent);
}

export const P = (player: number): Seg => ({ player });
export const T = (tile: number, bold = false): Seg => ({ tile, bold });
export const B = (bold: string): Seg => ({ bold });

// m`${P(1)} paid ${money(500)} to ${P(2)}`: a template whose holes are segments (or whole messages)
export function m(strings: TemplateStringsArray, ...values: (Seg | Msg)[]): Msg {
  const message: Msg = [];
  for (let i = 0; i < strings.length; i++) {
    const text = strings[i];
    if (text === undefined && !(i in strings)) continue;
    if (text !== '') message.push(text);
    if (i >= values.length) continue;
    const value = values[i];
    if (Array.isArray(value)) {
      for (let segment = 0; segment < value.length; segment++) {
        if (segment in value && value[segment] !== '') message.push(value[segment]);
      }
    } else if (value !== '') message.push(value);
  }
  return message;
}
