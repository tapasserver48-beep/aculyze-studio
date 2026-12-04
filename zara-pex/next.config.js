/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Route handlers run on the Node runtime by default; the research engine
  // uses Node fetch + no browser, so it works server-side.
};

module.exports = nextConfig;
