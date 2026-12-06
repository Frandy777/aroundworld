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

export function shortMoney(amount: number): string {
  const prefix = amount < 0 ? '-$' : '$';
  const abs = Math.abs(Math.round(amount));
  if (abs < 1000) return prefix + abs;
  if (abs < 1e6) {
    const scaled = abs < 1e5 ? Math.round(abs / 100) / 10 : Math.round(abs / 1000);
    return scaled >= 1000 ? `${prefix}1M` : `${prefix}${scaled}k`;
  }
  const millions = abs < 1e8 ? Math.round(abs / 1e5) / 10 : Math.round(abs / 1e6);
  return `${prefix}${millions}M`;
}

export const signedMoney = (amount: number) => (amount > 0 ? '+' : '') + money(amount);
export const percent = (rate: number) => `${Number((rate * 100).toFixed(2))}%`;
export const fixedPercent = (rate: number, digits: number) => `${(rate * 100).toFixed(digits)}%`;
