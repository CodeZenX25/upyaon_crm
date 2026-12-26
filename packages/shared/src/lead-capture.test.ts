import { describe, expect, it } from 'vitest';
import {
  EMBED_SCRIPT_SOURCE,
  HONEYPOT_FIELD,
  LeadFormBodySchema,
  buildEmbedSnippet,
  buildHtmlSnippet,
  escapeHtml,
  normalizeOrigin,
  parsePublicSubmission,
  readConsent,
  readHoneypot,
  readSubmissionId,
  sanitizeTouch,
  type FormField,
} from './index';

const fields: FormField[] = [
  { key: 'name', label: 'Name', required: true },
  { key: 'phone', label: 'Phone', required: true },
  { key: 'email', label: 'Email', required: false },
  { key: 'budgetMax', label: 'Budget', required: false },
  { key: 'purpose', label: 'Purpose', required: false },
  { key: 'message', label: 'Message', required: false },
];
const XSS = `"><script>alert(1)</script><img src=x onerror=alert(2)>`;

describe('LeadFormBodySchema', () => {
  const base = {
    name: 'Landing page',
    consentText: 'I agree to be contacted about this project.',
    allowedOrigins: ['https://example.com/contact', 'https://example.com', 'http://localhost:3000'],
  };
  it('applies defaults and normalizes origins', () => {
    const r = LeadFormBodySchema.parse(base);
    expect(r.status).toBe('active');
    expect(r.fields.map((f) => f.key)).toEqual(['name', 'phone']);
    expect(r.allowedOrigins).toEqual(['https://example.com', 'http://localhost:3000']);
  });
  it('rejects non-http origins, wildcards, missing consent text and an optional phone', () => {
    expect(LeadFormBodySchema.safeParse({ ...base, allowedOrigins: ['*'] }).success).toBe(false);
    expect(
      LeadFormBodySchema.safeParse({ ...base, allowedOrigins: ['javascript:alert(1)'] }).success,
    ).toBe(false);
    expect(LeadFormBodySchema.safeParse({ ...base, allowedOrigins: [] }).success).toBe(false);
    expect(LeadFormBodySchema.safeParse({ ...base, consentText: 'short' }).success).toBe(false);
    expect(
      LeadFormBodySchema.safeParse({
        ...base,
        fields: [
          { key: 'name', label: 'N', required: true },
          { key: 'phone', label: 'P', required: false },
        ],
      }).success,
    ).toBe(false);
  });
  it('rejects duplicate fields and a javascript: thank-you url', () => {
    const dup = [
      { key: 'name', label: 'N', required: true },
      { key: 'phone', label: 'P', required: true },
      { key: 'name', label: 'N2', required: true },
    ];
    expect(LeadFormBodySchema.safeParse({ ...base, fields: dup }).success).toBe(false);
    expect(
      LeadFormBodySchema.safeParse({ ...base, thankYouUrl: 'javascript:alert(1)' }).success,
    ).toBe(false);
  });
});

describe('normalizeOrigin', () => {
  it.each([
    ['https://a.com/x?y#z', 'https://a.com'],
    ['http://a.com:8080/', 'http://a.com:8080'],
    ['ftp://a.com', null],
    ['not a url', null],
    ['https://user:pw@a.com', null],
  ])('%s', (input, expected) => expect(normalizeOrigin(input)).toBe(expected));
});

describe('public submission parsing', () => {
  it('parses a valid submission and normalizes the phone', () => {
    const r = parsePublicSubmission(fields, {
      name: ' Rahim ',
      phone: '01712845679',
      email: 'Rahim@Example.com',
      budgetMax: '90,00,000',
      purpose: 'Own use',
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.phone.e164).toBe('+8801712845679');
      expect(r.data.email).toBe('rahim@example.com');
      expect(r.data.budgetMax).toBe(9000000);
      expect(r.data.purpose).toBe('own_use');
      expect(r.data.name).toBe('Rahim');
    }
  });
  it('reports every bad field and ignores fields the form does not have', () => {
    const r = parsePublicSubmission(fields, {
      phone: '123',
      email: 'nope',
      flatSize: '999',
      timeline: 'x',
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      const map = Object.fromEntries(r.issues.map((i) => [i.field, i.code]));
      expect(map).toMatchObject({ name: 'REQUIRED', phone: 'INVALID', email: 'INVALID' });
      expect(map).not.toHaveProperty('flatSize');
      expect(map).not.toHaveProperty('timeline');
    }
    const ok = parsePublicSubmission(fields, {
      name: 'A',
      phone: '01712845679',
      flatSize: '999999',
      timeline: 'zzz',
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.data.flatSize).toBeNull();
  });
  it('keeps XSS payloads as plain text and caps lengths', () => {
    const r = parsePublicSubmission(fields, { name: XSS, phone: '01712845679', message: XSS });
    expect(r.ok && r.data.name).toBe(XSS);
    const long = parsePublicSubmission(fields, { name: 'x'.repeat(121), phone: '01712845679' });
    expect(long.ok).toBe(false);
  });
  it('strips control characters', () => {
    const r = parsePublicSubmission(fields, { name: 'Ra\u0000him\u0007', phone: '01712845679' });
    expect(r.ok && r.data.name).toBe('Rahim');
  });
  it('reads consent, honeypot and submission id leniently', () => {
    expect(readConsent({ consent: true })).toBe(true);
    expect(readConsent({ consent: 'on' })).toBe(true);
    expect(readConsent({ consent: ['on'] })).toBe(true);
    expect(readConsent({ consent: 'false' })).toBe(false);
    expect(readConsent({ consent: 0 })).toBe(false);
    expect(readConsent({})).toBe(false);
    expect(readHoneypot({ [HONEYPOT_FIELD]: 'x' })).toBe(true);
    expect(readHoneypot({ [HONEYPOT_FIELD]: '  ' })).toBe(false);
    expect(readSubmissionId({ submissionId: 'a'.repeat(20) })).toBe('a'.repeat(20));
    expect(readSubmissionId({ submissionId: 'short' })).toBeNull();
    expect(readSubmissionId({ submissionId: 'bad id with spaces!!!' })).toBeNull();
  });
});

describe('sanitizeTouch', () => {
  it('maps snake and camel case, truncates, and drops a bad landing page', () => {
    const t = sanitizeTouch({
      utm_source: 'facebook',
      utmMedium: 'cpc',
      utm_campaign: 'c'.repeat(500),
      fbclid: 'abc',
      _fbp: 'fb.1.2.3',
      landing_page: 'javascript:alert(1)',
    });
    expect(t).toMatchObject({
      utmSource: 'facebook',
      utmMedium: 'cpc',
      fbclid: 'abc',
      fbp: 'fb.1.2.3',
    });
    expect(t.utmCampaign).toHaveLength(200);
    expect(t.landingPage).toBeUndefined();
    expect(sanitizeTouch({ landing_page: 'https://x.com/p?a=1' }).landingPage).toBe(
      'https://x.com/p?a=1',
    );
  });
});

describe('snippets', () => {
  const form = {
    formKey: 'lf_abcdefghijklmnopqrstuv',
    name: XSS,
    fields: fields.map((f) => ({ ...f, label: XSS })),
    consentText: XSS,
  };
  it('escapes every setting in the HTML snippet', () => {
    const html = buildHtmlSnippet(
      form,
      `https://api.example.com/api/public/leads/${form.formKey}?x="><b>`,
    );
    expect(html).not.toContain('<script>alert(1)');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;alert(1)');
    expect(html).toContain(`name="${HONEYPOT_FIELD}"`);
    expect(html).toContain('name="consent"');
    expect(html).toContain('name="utm_source"');
    expect(html).toContain('name="fbclid"');
    expect(html).toContain('method="POST"');
    // exactly one script: ours
    expect(html.match(/<script>/g)).toHaveLength(1);
  });
  it('escapes the embed snippet and ships a script that never uses innerHTML', () => {
    const e = buildEmbedSnippet(
      form,
      'https://api.example.com/x.js"><script>',
      'https://api.example.com',
    );
    expect(e).not.toContain('"><script>');
    expect(e).toContain('data-form-key="lf_abcdefghijklmnopqrstuv"');
    expect(EMBED_SCRIPT_SOURCE).not.toMatch(/innerHTML|outerHTML|document\.write|eval\(/);
    expect(() => new Function(EMBED_SCRIPT_SOURCE)).not.toThrow();
  });
  it('escapeHtml covers the dangerous characters', () => {
    expect(escapeHtml(`<>&"'\``)).toBe('&lt;&gt;&amp;&quot;&#39;&#96;');
  });
});
