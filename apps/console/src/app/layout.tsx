import type { Metadata } from "next";
import { Open_Sans, Poppins } from "next/font/google";
import { Providers } from "@/components/providers";
import { getLocale } from "@/lib/i18n-server";
import "./globals.css";

const openSans = Open_Sans({
  variable: "--font-sans",
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700"],
});

const poppins = Poppins({
  variable: "--font-display",
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700", "800"],
});

export const metadata: Metadata = {
  title: "Melonhelp Channels",
  description:
    "Consola de operador de Melonhelp Channels, el gateway open source de canales de mensajería.",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const locale = await getLocale();
  return (
    <html
      lang={locale}
      data-theme="light"
      style={{ colorScheme: "light" }}
      className={`${openSans.variable} ${poppins.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <Providers locale={locale}>{children}</Providers>
      </body>
    </html>
  );
}
