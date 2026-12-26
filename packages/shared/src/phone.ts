/**
 * Phone normalization. Pure functions (no I/O) so the API, the worker and the web app agree.
 *
 * Bangladesh mobile numbers are accepted as
 *   01XXXXXXXXX, 1XXXXXXXXX (leading zero lost in a spreadsheet), 8801XXXXXXXXX,
 *   +8801XXXXXXXXX, 008801XXXXXXXXX, +880 (0)1XXX-XXXXXX, and Bangla digits (০১৭...).
 * The operator digit (the second digit of the national number) must be 3-9.
 * Numbers from other countries are accepted only with a "+" (or "00") and 8-15 digits.
 *
 * "Suspicious" is a heuristic for placeholder or typed-in-a-hurry numbers (01711111111, 01712345678,
 * 01712121212). Suspicious numbers are valid but flagged, because rejecting real VIP numbers loses
 * real leads. Callers decide what to do with the flag.
 */

export const PHONE_INVALID_REASONS = [
  'empty',
  'too_long',
  'invalid_characters',
  'invalid_length',
  'invalid_operator',
  'not_mobile',
  'unsupported_format',
] as const;
export type PhoneInvalidReason = (typeof PHONE_INVALID_REASONS)[number];

export const PHONE_SUSPICIOUS_REASONS = [
  'all_same_digit',
  'repeated_run',
  'sequential',
  'repeating_pattern',
  'low_variety',
] as const;
export type PhoneSuspiciousReason = (typeof PHONE_SUSPICIOUS_REASONS)[number];

/** Bangladesh mobile operator by the 2-digit code after the leading 0. */
export const BD_OPERATORS: Readonly<Record<string, string>> = {
  '13': 'Grameenphone',
  '14': 'Banglalink',
  '15': 'Teletalk',
  '16': 'Robi (Airtel)',
  '17': 'Grameenphone',
  '18': 'Robi',
  '19': 'Banglalink',
};

export type PhoneCountry = 'BD' | 'OTHER';

export type PhoneResult =
  | {
      valid: true;
      /** "+8801712345678" */
      e164: string;
      country: PhoneCountry;
      /** BD only: "01712345678". Other countries: the E.164 value. */
      national: string;
      operator: string | null;
      suspicious: boolean;
      suspiciousReasons: PhoneSuspiciousReason[];
    }
  | { valid: false; reason: PhoneInvalidReason };

const BANGLA_DIGITS = '০১২৩৪৫৬৭৮৯';
const MAX_INPUT_LENGTH = 40;

const asciiDigits = (s: string) => s.replace(/[০-৯]/g, (d) => String(BANGLA_DIGITS.indexOf(d)));

const invalid = (reason: PhoneInvalidReason): PhoneResult => ({ valid: false, reason });

function longestRun(digits: string, step: 0 | 1 | -1): number {
  let best = 1;
  let run = 1;
  for (let i = 1; i < digits.length; i++) {
    const diff = Number(digits[i]) - Number(digits[i - 1]);
    if (diff === step) {
      run += 1;
      best = Math.max(best, run);
    } else {
      run = 1;
    }
  }
  return best;
}

/** Heuristics on the subscriber part of a number (the digits after the operator code). */
export function suspiciousReasons(subscriber: string): PhoneSuspiciousReason[] {
  const out: PhoneSuspiciousReason[] = [];
  const s = subscriber;
  if (s.length < 6) return out;
  const distinct = new Set(s).size;
  if (distinct === 1) out.push('all_same_digit');
  else if (longestRun(s, 0) >= 6) out.push('repeated_run');
  if (distinct > 1 && (longestRun(s, 1) >= 6 || longestRun(s, -1) >= 6)) out.push('sequential');
  if (distinct > 1) {
    for (const k of [2, 3, 4]) {
      if ([...s].every((ch, i) => ch === s[i % k])) {
        out.push('repeating_pattern');
        break;
      }
    }
  }
  if (distinct === 2 && !out.includes('repeating_pattern')) out.push('low_variety');
  return out;
}

function bdMobile(rest: string): PhoneResult {
  // rest = digits after the country code and any trunk 0, e.g. "1712345678"
  if (!rest.startsWith('1')) return invalid('not_mobile');
  if (rest.length !== 10) return invalid('invalid_length');
  const code = rest.slice(0, 2);
  if (!(code in BD_OPERATORS)) return invalid('invalid_operator');
  const reasons = suspiciousReasons(rest.slice(2));
  return {
    valid: true,
    e164: `+880${rest}`,
    country: 'BD',
    national: `0${rest}`,
    operator: BD_OPERATORS[code] ?? null,
    suspicious: reasons.length > 0,
    suspiciousReasons: reasons,
  };
}

export function normalizePhone(input: unknown): PhoneResult {
  if (typeof input !== 'string') return invalid('empty');
  const raw = input.trim();
  if (raw === '') return invalid('empty');
  if (raw.length > MAX_INPUT_LENGTH) return invalid('too_long');

  const cleaned = asciiDigits(raw).replace(/[\s\u00a0().-]/g, '');
  const hasPlus = cleaned.startsWith('+');
  const body = hasPlus ? cleaned.slice(1) : cleaned;
  if (!/^\d+$/.test(body)) return invalid('invalid_characters');

  let digits = body;
  let international = hasPlus;
  if (!hasPlus && digits.startsWith('00')) {
    digits = digits.slice(2);
    international = true;
  }

  if (international) {
    if (digits.startsWith('880')) {
      let rest = digits.slice(3);
      if (rest.startsWith('0')) rest = rest.slice(1); // "+880 (0)1712..." trunk zero
      return bdMobile(rest);
    }
    if (digits.length < 8 || digits.length > 15 || digits.startsWith('0'))
      return invalid('invalid_length');
    const reasons = suspiciousReasons(digits.slice(-8));
    return {
      valid: true,
      e164: `+${digits}`,
      country: 'OTHER',
      national: `+${digits}`,
      operator: null,
      suspicious: reasons.length > 0,
      suspiciousReasons: reasons,
    };
  }

  if (digits.startsWith('880')) return bdMobile(digits.slice(3));
  if (digits.startsWith('01')) {
    if (digits.length !== 11) return invalid('invalid_length');
    return bdMobile(digits.slice(1));
  }
  if (digits.startsWith('1') && digits.length === 10) return bdMobile(digits);
  if (digits.startsWith('0')) return invalid('not_mobile'); // landline or unknown national format
  return invalid('unsupported_format');
}

/** True when the number is valid but looks fake. Invalid numbers return false (they fail earlier). */
export const isFakePhone = (input: unknown): boolean => {
  const r = normalizePhone(input);
  return r.valid && r.suspicious;
};

/** "+8801712345678" -> "+88017******78": for places that must not show a whole number. */
export function maskPhone(e164: string): string {
  if (e164.length < 8) return '*'.repeat(e164.length);
  return `${e164.slice(0, 6)}${'*'.repeat(e164.length - 8)}${e164.slice(-2)}`;
}
