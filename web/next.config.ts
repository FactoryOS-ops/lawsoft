import type { NextConfig } from 'next';
import { dirname } from 'node:path';

const given = process.env.API_URL || 'http://localhost:4000', API = given.includes('://') ? given : `http://${given}`;
const config: NextConfig = {
  turbopack: { root: dirname(__dirname) },
  devIndicators: false,
  poweredByHeader: false,
  rewrites: async () => [{ source: '/api/:path*', destination: `${API}/api/:path*` }],
  headers: async () => [{ source: '/:path*', headers: [
    { key: 'X-Frame-Options', value: 'DENY' }, { key: 'X-Content-Type-Options', value: 'nosniff' }, { key: 'Referrer-Policy', value: 'same-origin' },
    { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'" },
    ...(process.env.NODE_ENV === 'production' ? [{ key: 'Strict-Transport-Security', value: 'max-age=31536000' }] : []) ] }],
};
export default config;
