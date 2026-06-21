import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Vessify — Transaction Parser",
  description: "Parse and manage your bank transactions with AI-powered extraction. Supports SMS, email, and structured formats.",
  keywords: ["transaction parser", "bank", "finance", "Vessify"],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <div className="glow-blob" aria-hidden="true" />
        {children}
      </body>
    </html>
  );
}
