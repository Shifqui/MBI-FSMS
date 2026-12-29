import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // The embedded database loads its own files from node_modules
  serverExternalPackages: ['@electric-sql/pglite', 'pg'],
  poweredByHeader: false,
  experimental: { agentUpgrade: false },
  headers: async () => [{
    source: '/:path*',
    headers: [
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'same-origin' },
    ],
  }],
};

export default nextConfig;
