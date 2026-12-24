import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const config: NextConfig = {
  output: 'standalone',
  // fileURLToPath, bukan .pathname: di Windows pathname jadi "/D:/..." dan build gagal.
  outputFileTracingRoot: fileURLToPath(new URL('../..', import.meta.url)),
  poweredByHeader: false,
  devIndicators: false,
  async headers() {
    return [{ source: '/:path*', headers: [
      { key: 'x-frame-options', value: 'DENY' },
      { key: 'x-content-type-options', value: 'nosniff' },
      { key: 'referrer-policy', value: 'same-origin' },
    ] }];
  },
};
export default config;
