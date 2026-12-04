import './globals.css';

export const metadata = {
  title: 'Zara Pex Chat',
  description: 'Chat, research, plan, draft mail and generate images — in one place.',
  manifest: undefined,
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  themeColor: '#0b1020',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
