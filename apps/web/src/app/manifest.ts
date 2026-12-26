import type { MetadataRoute } from 'next';

// Manifest strings are static: the web app manifest cannot follow the per-user language cookie.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'RE-CRM',
    short_name: 'RE-CRM',
    description: 'Real estate CRM and marketing intelligence',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#f8fafc',
    theme_color: '#4338ca',
    icons: [
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
    ],
  };
}
