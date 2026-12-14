import type { Metadata, Viewport } from 'next'
import { Barlow_Condensed, Heebo, Playfair_Display, Source_Sans_3 } from 'next/font/google'
import { Analytics } from '@vercel/analytics/next'
import './globals.css'

// Typography shared with Harnesslink (staging.harnesslink.com).
const serif = Playfair_Display({ subsets: ['latin'], variable: '--hl-serif', display: 'swap', weight: ['600', '700'] })
const label = Barlow_Condensed({ subsets: ['latin'], variable: '--hl-label', display: 'swap', weight: ['600', '700'] })
const body = Source_Sans_3({ subsets: ['latin'], variable: '--hl-body', display: 'swap', weight: ['400', '600', '700'] })
const ui = Heebo({ subsets: ['latin'], variable: '--hl-ui', display: 'swap', weight: ['500', '600', '700'] })

export const metadata: Metadata = {
  title: 'HarnessBid | Standardbred auctions online',
  description: 'Timed online auctions for standardbred pacers and trotters, with approved bidders, protected reserves and soft-close bidding. Plus a marketplace for harness racing gear.',
  generator: 'HarnessBid',
  keywords: ['harness racing', 'horse auctions', 'standardbred', 'racing equipment', 'bloodstock', 'trotters', 'pacers'],
  icons: {
    icon: '/logo.png',
    apple: '/logo.png',
  },
}

export const viewport: Viewport = {
  themeColor: '#00205E',
  width: 'device-width',
  initialScale: 1,
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en" className={`${serif.variable} ${label.variable} ${body.variable} ${ui.variable} bg-background`}>
      <body className="font-sans antialiased">
        {children}
        {process.env.NODE_ENV === 'production' && <Analytics />}
      </body>
    </html>
  )
}
