import type { Metadata } from "next";
import "./globals.css";
import "./paper-theme.css";

export const metadata: Metadata = {
  title: "Content Studio | Content intelligence",
  description: "Content performance, competitor signals, and a focused remake queue for your accounts.",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

// System fonts only (SF Pro on Apple devices, Inter if installed): no font request blocks the first paint.

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="paper">
      <body className="antialiased">{children}</body>
    </html>
  );
}
