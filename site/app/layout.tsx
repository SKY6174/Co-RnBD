import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "../styles.css";
import "../submission.css";
import "../operations.css";
import "../member-documents.css";
import "../chair.css";
import "../legal.css";

export const metadata: Metadata = {
  title: "TVET Co-R&BD Conference",
  applicationName: "TVET Co-R&BD",
  icons: {
    icon: "/favicon.png",
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180" }],
  },
  appleWebApp: {
    capable: true,
    title: "TVET Co-R&BD",
    statusBarStyle: "default",
  },
};

const fontStyles = "https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=Noto+Sans+KR:wght@400;500;600;700;800&display=swap";

// Keep a slow font provider off the critical path for sign-in and registration.
const bootstrap = `document.addEventListener("DOMContentLoaded", function () {
  const fonts = document.createElement("link");
  fonts.rel = "stylesheet";
  fonts.href = ${JSON.stringify(fontStyles)};
  document.head.appendChild(fonts);
});
if ("serviceWorker" in navigator) {
  window.addEventListener("load", function () {
    navigator.serviceWorker.register("/sw.js").catch(function () {});
  });
}`;

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#08201e",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ko">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="preload" as="style" href={fontStyles} />
        <noscript><link rel="stylesheet" href={fontStyles} /></noscript>
      </head>
      <body>
        {children}
        <script dangerouslySetInnerHTML={{ __html: bootstrap }} />
      </body>
    </html>
  );
}
