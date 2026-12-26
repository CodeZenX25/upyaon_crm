import { describe, expect, it } from 'vitest';
import { isFakePhone, maskPhone, normalizePhone, suspiciousReasons } from './phone';
import type { PhoneInvalidReason } from './phone';

const E164 = '+8801712845679';

describe('normalizePhone: accepted Bangladesh formats', () => {
  const same: Array<[string, string]> = [
    ['01712845679', 'national'],
    ['+8801712845679', 'plus country code'],
    ['8801712845679', 'country code without plus'],
    ['008801712845679', '00 international prefix'],
    ['1712845679', 'leading zero lost'],
    ['+880 1712-845679', 'spaces and dash'],
    ['01712-845-679', 'dashes'],
    ['(017) 12845679', 'brackets'],
    ['+880 (0)1712 845679', 'trunk zero in brackets'],
    ['  01712845679  ', 'surrounding spaces'],
    ['০১৭১২৮৪৫৬৭৯', 'Bangla digits'],
    ['+৮৮০১৭১২৮৪৫৬৭৯', 'Bangla digits with plus'],
    ['017.1284.5679', 'dots'],
    ['\u00a001712845679', 'non-breaking space'],
  ];
  it.each(same)('%s (%s) -> %s', (input) => {
    const r = normalizePhone(input);
    expect(r).toMatchObject({ valid: true, e164: E164, country: 'BD', national: '01712845679' });
  });

  it.each([
    ['013', 'Grameenphone'],
    ['014', 'Banglalink'],
    ['015', 'Teletalk'],
    ['016', 'Robi (Airtel)'],
    ['017', 'Grameenphone'],
    ['018', 'Robi'],
    ['019', 'Banglalink'],
  ])('operator code %s is %s', (code, operator) => {
    const r = normalizePhone(`${code}8247591`.padEnd(11, '3').slice(0, 11));
    expect(r).toMatchObject({ valid: true, operator });
  });
});

describe('normalizePhone: rejected input', () => {
  const bad: Array<[unknown, PhoneInvalidReason]> = [
    ['', 'empty'],
    ['   ', 'empty'],
    [null, 'empty'],
    [undefined, 'empty'],
    [1712845679, 'empty'],
    ['0'.repeat(41), 'too_long'],
    ['01712-34567x', 'invalid_characters'],
    ['call me', 'invalid_characters'],
    ['0171234567', 'invalid_length'],
    ['017123456789', 'invalid_length'],
    ['+88017123456', 'invalid_length'],
    ['+880171234567890', 'invalid_length'],
    ['01212845679', 'invalid_operator'],
    ['01012845679', 'invalid_operator'],
    ['+8801112845679', 'invalid_operator'],
    ['+88028123456', 'not_mobile'],
    ['0281234567', 'not_mobile'],
    ['+1', 'invalid_length'],
    ['+0123456789', 'invalid_length'],
    ['5551234', 'unsupported_format'],
  ];
  it.each(bad)('%j is rejected as %s', (input, reason) => {
    expect(normalizePhone(input)).toEqual({ valid: false, reason });
  });
});

describe('normalizePhone: other countries', () => {
  it('accepts a plus number with 8-15 digits', () => {
    expect(normalizePhone('+14155550132')).toMatchObject({
      valid: true,
      e164: '+14155550132',
      country: 'OTHER',
      operator: null,
    });
    expect(normalizePhone('0044 7911 123456')).toMatchObject({
      valid: true,
      e164: '+447911123456',
    });
  });
  it('does not guess a country for a number without a plus', () => {
    expect(normalizePhone('4155550132').valid).toBe(false);
  });
});

describe('fake number heuristics', () => {
  it.each([
    ['01711111111', 'all_same_digit'],
    ['01700000000', 'all_same_digit'],
    ['01712345678', 'sequential'],
    ['01787654321', 'sequential'],
    ['01712121212', 'repeating_pattern'],
    ['01712341234', 'repeating_pattern'],
    ['01755555512', 'repeated_run'],
    ['01711112222', 'low_variety'],
  ])('%s is suspicious (%s)', (input, reason) => {
    const r = normalizePhone(input);
    expect(r).toMatchObject({ valid: true, suspicious: true });
    if (r.valid) expect(r.suspiciousReasons).toContain(reason);
    expect(isFakePhone(input)).toBe(true);
  });

  it.each(['01712845679', '01819876203', '01537261849', '+14155550132'])(
    '%s looks real',
    (input) => {
      expect(isFakePhone(input)).toBe(false);
    },
  );

  it('invalid numbers are not "fake", they are invalid', () => {
    expect(isFakePhone('123')).toBe(false);
  });

  it('short subscribers are never flagged', () => {
    expect(suspiciousReasons('111')).toEqual([]);
  });
});

describe('maskPhone', () => {
  it('keeps the start and the last two digits', () => {
    expect(maskPhone('+8801712845679')).toBe('+88017******79');
    expect(maskPhone('+1234')).toBe('*****');
  });
});
