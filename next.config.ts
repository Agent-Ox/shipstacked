import type { NextConfig } from "next";

// Baseline security headers on every response. No page is designed to be
// framed (receipts share by link, not iframe), so framing is denied outright.
// A script-src CSP is deliberately not set here: it needs nonces for Next's
// inline scripts plus PostHog/Stripe allowances and its own verification pass.
const securityHeaders = [
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(self)" },
];

const nextConfig: NextConfig = {
  async headers() {
    return [{ source: "/(.*)", headers: securityHeaders }];
  },
};

export default nextConfig;
