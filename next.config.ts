import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          // Lets GoHighLevel (any https funnel / custom domain) embed the app in an iframe
          { key: 'Content-Security-Policy', value: "frame-ancestors 'self' https:;" },
        ],
      },
    ];
  },
};

export default nextConfig;
