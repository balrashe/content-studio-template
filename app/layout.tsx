import type { Metadata } from "next";
import "./globals.css";
import "./paper-theme.css";

export const metadata: Metadata = {
  title: "Content Studio | Content intelligence",
  description: "Content performance, competitor signals, and a focused remake queue for your_handle.",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

// Geist is loaded from a stylesheet link rather than an @import inside paper-theme.css: an @import is fetched only
// after the CSS that contains it, which held up the first paint. display=swap keeps text visible meanwhile.
const FONTS = "https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700&display=swap";

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="paper">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href={FONTS} />
      </head>
      <body className="antialiased">{children}</body>
    </html>
  );
}
