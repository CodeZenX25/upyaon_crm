import { describe, expect, it } from 'vitest';
import {
  classifyMetaQuestion,
  cleanMetaText,
  normalizeTimeline,
  parseBudgetAnswer,
  parseFlatSizeAnswer,
  parseLocationAnswer,
} from './meta-answers';

describe('cleanMetaText', () => {
  it.each([
    ['আপনি_কবে_নাগাদ_ফ্ল্যাট_কিনতে_চান?', 'আপনি কবে নাগাদ ফ্ল্যাট কিনতে চান?'],
    ['৩_মাসের_মধ্যে', '৩ মাসের মধ্যে'],
    ['which_floor_do_you_prefer?', 'which floor do you prefer?'],
    ['__a___b_', 'a b'],
    ['line_one\nline_two', 'line one\nline two'],
    ['mail_me at john_doe@example.com', 'mail me at john_doe@example.com'],
    ['https://example.com/a_b', 'https://example.com/a_b'],
    ['', ''],
  ])('%j -> %j, and again changes nothing', (raw, clean) => {
    expect(cleanMetaText(raw)).toBe(clean);
    expect(cleanMetaText(clean)).toBe(clean);
  });
});

describe('normalizeTimeline', () => {
  it.each([
    ['৩_মাসের_মধ্যে', 'within_3_months'],
    ['৩ মাসের মধ্যে', 'within_3_months'],
    ['তিন মাসের মধ্যে', 'within_3_months'],
    ['১-৩ মাস', 'within_3_months'],
    ['১৫ দিনের মধ্যে', 'within_3_months'],
    ['৬_মাসের_মধ্যে', 'within_6_months'],
    ['৩ থেকে ৬ মাসের মধ্যে', 'within_6_months'],
    ['৩ মাস থেকে ৬ মাস', 'within_6_months'],
    ['ছয় মাসের মধ্যে', 'within_6_months'],
    ['১ বছরের মধ্যে', 'within_12_months'],
    ['এক_বছরের_মধ্যে', 'within_12_months'],
    ['২ বছরের মধ্যে', 'later'],
    ['৬ মাস পরে', 'later'],
    ['৬ মাসের বেশি', 'later'],
    ['এখনই', 'immediate'],
    ['যত দ্রুত সম্ভব', 'immediate'],
    ['পরে', 'later'],
    ['এখনো নিশ্চিত না', 'unknown'],
    ['Within_3_Months', 'within_3_months'],
    ['3 – 6 months', 'within_6_months'],
    ['not more than 6 months', 'within_6_months'],
    ['6+ months', 'later'],
    ['after one year', 'later'],
    ['ASAP', 'immediate'],
    ['not sure', 'unknown'],
    ['within_12_months', 'within_12_months'],
    ['immediate', 'immediate'],
    ['later', 'later'],
  ])('%s -> %s', (raw, expected) => {
    expect(normalizeTimeline(raw)).toBe(expected);
    expect(normalizeTimeline(raw.normalize('NFD'))).toBe(expected);
  });

  it.each(['', '???', 'হ্যাঁ', 'এখনই না', 'not now', '1 year 6 months', 'after 1 month', '৩'])(
    'does not guess: %j',
    (raw) => expect(normalizeTimeline(raw)).toBeNull(),
  );
});

describe('budget, flat size and place', () => {
  it.each([
    ['৫০-৬০_লাখ', 5_000_000, 6_000_000],
    ['৮০ লাখ থেকে ১ কোটি', 8_000_000, 10_000_000],
    ['১ কোটি ২০ লাখ', null, 12_000_000],
    ['1.5 crore', null, 15_000_000],
    ['৫০ লাখের নিচে', null, 5_000_000],
    ['৮০ লাখ পর্যন্ত', null, 8_000_000],
    ['above_1_crore', 10_000_000, null],
    ['১ কোটির বেশি', 10_000_000, null],
    ['1 crore+', 10_000_000, null],
    ['৳ 90,00,000 টাকা', null, 9_000_000],
    ['6000000', null, 6_000_000],
  ])('budget %s', (raw, min, max) => {
    expect(parseBudgetAnswer(raw)).toEqual({ min, max });
  });
  it.each(['৫০', '50-60', '৫০-৬০ লাখ, কিস্তিতে', '1 crore - 50 lakh', 'কথা বলে ঠিক করব', ''])(
    'budget is not guessed: %j',
    (raw) => expect(parseBudgetAnswer(raw)).toBeNull(),
  );

  it('reads one size, not a range or a number of rooms', () => {
    for (const s of ['১২০০_স্কয়ার_ফিট', '1,200 sq ft', '1200 sft', '১২০০ বর্গফুট', '1200'])
      expect(parseFlatSizeAnswer(s)).toBe(1200);
    for (const s of ['1200-1500 sqft', '3 bed', '3', '']) expect(parseFlatSizeAnswer(s)).toBeNull();
  });

  it('keeps a place, not a yes or no', () => {
    expect(parseLocationAnswer('বসুন্ধরা_আ/এ')).toBe('বসুন্ধরা আ/এ');
    for (const s of ['হ্যাঁ', 'Yes', ' ', 'x'.repeat(201)]) expect(parseLocationAnswer(s)).toBeNull();
  });
});

describe('classifyMetaQuestion', () => {
  it.each([
    ['আপনি_কবে_নাগাদ_ফ্ল্যাট_কিনতে_চান?', 'timeline'],
    ['when_are_you_planning_to_buy?', 'timeline'],
    ['আপনার_বাজেট_কত?', 'budgetMax'],
    ['what_is_your_budget?', 'budgetMax'],
    ['কোন_এলাকায়_ফ্ল্যাট_খুঁজছেন?', 'locationPreference'],
    ['which_area?', 'locationPreference'],
    ['কত_স্কয়ার_ফিটের_ফ্ল্যাট_চান?', 'flatSize'],
    ['preferred_flat_size', 'flatSize'],
    ['when_should_we_call_you?', null],
    ['কখন_কল_করলে_ভালো_হয়?', null],
    ['monthly_installment_budget', null],
    ['আপনি_বর্তমানে_কোন_এলাকায়_থাকেন?', null],
    ['do_you_like_this_location?', null],
    ['which_floor_do_you_prefer?', null],
  ])('%s -> %s', (key, field) => expect(classifyMetaQuestion(key)).toBe(field));
});
