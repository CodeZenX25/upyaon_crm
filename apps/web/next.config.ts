import type { NextConfig } from 'next';

const apiUrl = process.env.API_URL;
if (!apiUrl) {
  throw new Error('Invalid configuration for web: API_URL is required (see apps/web/.env.example)');
}

const nextConfig: NextConfig = {
  poweredByHeader: false,
  transpilePackages: ['@re-crm/shared'],
  // Same-origin proxy to the API: no browser CORS needed for the web app.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiUrl.replace(/\/$/, '')}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
    ];
  },
};

export default nextConfig;
