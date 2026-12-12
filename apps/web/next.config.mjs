import { readFileSync } from 'node:fs';

// One version number for the whole app: the "version" in apps/mobile/app.json.
let version = 'dev';
try { version = JSON.parse(readFileSync(new URL('../mobile/app.json', import.meta.url), 'utf8')).expo.version; } catch { /* not copied in */ }
const built = new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

/** @type {import('next').NextConfig} */
const nextConfig = {
  env: {
    NEXT_PUBLIC_APP_VERSION: `${version} (browser, built ${built}${process.env.GITHUB_RUN_NUMBER ? `, build ${process.env.GITHUB_RUN_NUMBER}` : ''})`,
  },
  // A static site: Caddy serves the files. No Node server is needed in production.
  output: 'export',
  images: { unoptimized: true },
  transpilePackages: ['@planahead/core', 'react-native-web'],
  webpack: (config) => {
    config.resolve.alias = { ...(config.resolve.alias || {}), 'react-native$': 'react-native-web' };
    config.resolve.extensions = ['.web.tsx', '.web.ts', '.web.js', ...config.resolve.extensions];
    // PowerSync's browser database (wa-sqlite) is WebAssembly.
    config.experiments = { ...config.experiments, asyncWebAssembly: true, topLevelAwait: true };
    return config;
  },
};
export default nextConfig;
