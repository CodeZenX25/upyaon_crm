import { EMBED_SCRIPT_SOURCE } from '@re-crm/shared';

export const dynamic = 'force-static';

/** GET /api/public/forms/embed.js: the embeddable form script. Static, same for every form. */
export function GET(): Response {
  return new Response(EMBED_SCRIPT_SOURCE, {
    status: 200,
    headers: {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      // A <script src> from another site is a no-cors request: same-site CORP would block it.
      'Cross-Origin-Resource-Policy': 'cross-origin',
    },
  });
}
