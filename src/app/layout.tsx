import type { Metadata, Viewport } from 'next'
import './globals.css'
import NavBar from '@/app/components/NavBar'
import FooterBar from '@/app/components/FooterBar'
import { buildOrganizationJsonLd } from '@/lib/jsonld/organization'
import { PostHogProvider } from '@/components/PostHogProvider'
import { serializeJsonLd } from '@/lib/jsonld/serialize'

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  interactiveWidget: 'overlays-content',
}

export const metadata: Metadata = {
  verification: {
    google: 'gHqKduL9mCKWg27jtuLbCvjy-nn-utiIIEn1hlUFZzQ',
  },
  // Google's result favicon is fetched from /favicon.ico or a raster icon
  // (multiple of 48px); SVG-only icons are not reliably picked up. iOS ignores
  // SVG apple-touch icons, so it gets a PNG.
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: '16x16 32x32 48x48' },
      { url: '/icon-512.png', type: 'image/png', sizes: '512x512' },
      { url: '/icon.svg', type: 'image/svg+xml' },
    ],
    shortcut: '/favicon.ico',
    apple: { url: '/apple-icon.png', sizes: '180x180' },
  },
  title: {
    default: 'ShipStacked — The proof-of-work platform for AI-native builders',
    template: '%s | ShipStacked',
  },
  description: 'The hiring platform for AI-native builders. Find verified developers, prompt engineers, and AI automation specialists who prove their skills with real projects.',
  metadataBase: new URL('https://shipstacked.com'),
  openGraph: {
    siteName: 'ShipStacked',
    type: 'website',
    locale: 'en_US',
    url: 'https://shipstacked.com',
    title: 'ShipStacked — The proof-of-work platform for AI-native builders',
    description: 'The hiring platform for AI-native builders. Find verified developers, prompt engineers, and AI automation specialists who prove their skills with real projects.',
    images: [{ url: '/og?v=2', width: 1200, height: 630, alt: 'ShipStacked' }],
  },
  twitter: {
    card: 'summary_large_image',
    site: '@ShipStacked',
    title: 'ShipStacked — The proof-of-work platform for AI-native builders',
    description: 'The hiring platform for AI-native builders. Verified skills. Real projects. Free to prove you can build.',
    images: ['/og?v=2'],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true },
  },
  alternates: {
    canonical: 'https://shipstacked.com',
  },
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const orgLd = buildOrganizationJsonLd()

  return (
    <html lang="en">
      <body>
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(orgLd) }} />
        <PostHogProvider>
          <NavBar />
          <div style={{ paddingTop: 52 }}>{children}</div>
          <FooterBar />
        </PostHogProvider>
      </body>
    </html>
  )
}
