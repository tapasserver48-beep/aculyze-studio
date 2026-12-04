import './globals.css';

export const metadata = {
  title: 'Zara Pex',
  description: 'Chat, research, plan, draft email and generate images — in one place.',
  applicationName: 'Zara Pex',
  appleWebApp: { capable: true, statusBarStyle: 'default', title: 'Zara Pex' },
  icons: {
    icon: [{ url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180' }],
  },
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#faf9f5' },
    { media: '(prefers-color-scheme: dark)', color: '#1f1d1a' },
  ],
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
