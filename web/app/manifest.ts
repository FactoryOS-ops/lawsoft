import type { MetadataRoute } from 'next';
export default function manifest(): MetadataRoute.Manifest {
  return { name: 'LawSoft', short_name: 'LawSoft', description: 'Cases, hearings and clients for a law firm', start_url: '/', display: 'standalone', background_color: '#ffffff', theme_color: '#3b2a78',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }, { src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }] };
}
