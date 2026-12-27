import { createHmac } from 'node:crypto';
import { resetConfigCache } from '../config';

/** Throwaway values for tests only. */
export const META_ENV = {
  SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  META_APP_SECRET: 'test-app-secret-0123456789',
  META_WEBHOOK_VERIFY_TOKEN: 'test-verify-token-0123456789',
  META_GRAPH_API_VERSION: 'v99.0',
} as const;
export const PAGE_ID = '700000000000001';
export const APP_ID = '800000000000001';
export const FORM_ID = '600000000000001';
export const PAGE_TOKEN = 'EAAtest-page-token-never-log-me';

export function setMetaEnv(on = true): void {
  // Off = empty, not deleted: a deleted variable would be filled in from the developer's own .env.
  for (const [k, v] of Object.entries(META_ENV)) process.env[k] = on ? v : '';
  resetConfigCache();
}

export const sign = (raw: string, secret: string = META_ENV.META_APP_SECRET) =>
  `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;

export interface FakeLead {
  id: string;
  form_id: string;
  created_time: string;
  field_data: Array<{ name: string; values: string[] }>;
  [extra: string]: unknown;
}

let seq = 0;
export function fakeLead(over: Partial<FakeLead> = {}, answers: Record<string, string> = {}) {
  seq += 1;
  const lead: FakeLead = {
    id: `9000000000${String(seq).padStart(6, '0')}`,
    form_id: FORM_ID,
    created_time: '2026-12-20T10:00:00+0000',
    campaign_id: '2200000000000001',
    campaign_name: 'Booking campaign',
    adset_id: '4400000000000001',
    adset_name: 'Dhaka 25-55',
    ad_id: '3300000000000001',
    ad_name: 'Video ad',
    platform: 'fb',
    is_organic: false,
    field_data: Object.entries({
      full_name: `Graph Person ${seq}`,
      phone_number: `+88017${String(10_000_000 + seq * 7919)}`,
      ...answers,
    }).map(([name, value]) => ({ name, values: [value] })),
    ...over,
  };
  return lead;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });
export const graphError = (code: number, status = 400, headers: Record<string, string> = {}) =>
  // The real API puts tokens and personal data into messages; make sure ours never repeats them.
  json({ error: { code, message: `bad ${PAGE_TOKEN} +8801712345678` } }, status, headers);

/** An in-memory Graph API. Use as `fetch`. */
export class FakeGraph {
  leads = new Map<string, FakeLead>();
  token = { is_valid: true, app_id: APP_ID, expires_at: 0, scopes: ['leads_retrieval'] };
  calls: Array<{ path: string; url: string; auth: string | null }> = [];
  /** Answers to give first, before the normal behaviour, for paths that match. */
  private queue: Array<{ match: RegExp; answer: () => Response }> = [];
  pageSize = 2;

  add(...leads: FakeLead[]): void {
    for (const l of leads) this.leads.set(l.id, l);
  }
  /** Make the next `times` calls whose path matches fail. */
  failNext(match: RegExp, answer: () => Response, times = 1): void {
    for (let i = 0; i < times; i++) this.queue.push({ match, answer });
  }

  fetch = async (input: URL | string, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v99\.0\//, '');
    const auth = new Headers(init?.headers).get('authorization');
    this.calls.push({ path, url: String(url), auth });
    const i = this.queue.findIndex((q) => q.match.test(path));
    if (i >= 0) return (this.queue.splice(i, 1)[0] as { answer: () => Response }).answer();

    if (path === 'debug_token') return json({ data: this.token });
    if (path === PAGE_ID) return json({ id: PAGE_ID, name: 'Test Page' });
    if (path === `${PAGE_ID}/subscribed_apps`) return json({ success: true });
    const form = { id: FORM_ID, name: 'Booking form', questions: this.questions() };
    if (path === `${PAGE_ID}/leadgen_forms`) return json({ data: [form] });
    if (path === FORM_ID) return json(form);
    if (path === `${FORM_ID}/leads`) {
      const [filter] = JSON.parse(url.searchParams.get('filtering') ?? '[{"value":0}]') as [
        { value: number },
      ];
      const all = [...this.leads.values()].filter(
        (l) => Date.parse(l.created_time) / 1000 > filter.value,
      );
      const from = Number(url.searchParams.get('after') ?? 0);
      const next = from + this.pageSize;
      return json({
        data: all.slice(from, next).map(({ id, created_time }) => ({ id, created_time })),
        paging: {
          cursors: { after: String(next) },
          ...(next < all.length ? { next: `https://graph.test/?access_token=${PAGE_TOKEN}` } : {}),
        },
      });
    }
    const lead = this.leads.get(path);
    return lead ? json(lead) : graphError(100);
  };

  private questions() {
    const keys = new Set([...this.leads.values()].flatMap((l) => l.field_data.map((f) => f.name)));
    return [...keys].map((key) => ({ key, label: key }));
  }
}

export const notification = (...ids: string[]) =>
  JSON.stringify({
    object: 'page',
    entry: [
      {
        id: PAGE_ID,
        time: 1,
        changes: ids.map((id) => ({
          field: 'leadgen',
          value: {
            leadgen_id: id,
            page_id: PAGE_ID,
            form_id: FORM_ID,
            created_time: 1_797_760_800,
          },
        })),
      },
    ],
  });
