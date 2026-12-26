import { NextResponse } from 'next/server';
import { escapeHtml } from '@re-crm/shared';

const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

/** Minimal result page for a plain HTML form post (no JavaScript). Every value is escaped. */
export function htmlResultPage(message: string, ok: boolean, status: number): NextResponse {
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${ok ? 'Thank you' : 'Something went wrong'}</title><style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5}</style></head><body><main><h1>${escapeHtml(message)}</h1>${ok ? '' : '<p>Please go back and try again.</p>'}</main></body></html>`;
  return new NextResponse(body, { status, headers: PAGE_HEADERS });
}

export function redirectAfterSubmit(url: string): NextResponse {
  return new NextResponse(null, {
    status: 303,
    headers: { Location: url, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}

/** A browser navigation from a plain <form>, as opposed to a fetch from the embed script. */
export function isFormNavigation(req: Request): boolean {
  const type = (req.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
  return (
    type === 'application/x-www-form-urlencoded' &&
    (req.headers.get('accept') ?? '').includes('text/html')
  );
}
