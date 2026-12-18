import React, { Suspense } from "react";
import "./globals.css";
import "./christmas.css";
import { getCrmTheme } from "@/lib/server/crm-theme";
import { CrmTheme } from "@/components/crm-theme";
import type { Metadata } from "next";
import localFont from "next/font/local";
import { AuthProvider } from "@/lib/contexts/auth-context";
import { AccessControlProvider } from "@/lib/contexts/access-control-context";
import { AzureMsalProvider } from "@/components/azure-msal-provider";
import { Toaster } from "@/components/ui/toaster";
import { AppLayout } from "@/components/app-layout";
import { ErrorBoundary } from "@/components/error-boundary";
import { QueryProvider } from "@/app/providers/query-provider";
import { NotificationProvider } from "@/lib/providers/notification-provider";
import { GlobalLoader } from "@/components/loader/GlobalLoader";
import { CrmSecurityGate } from '@/components/crm-security-gate';

const bebasNeue = localFont({
  src: "./fonts/BebasNeue-Regular.ttf",
  variable: "--font-bebas",
  weight: "400",
  display: "swap",
});

const plusJakartaSans = localFont({
  src: "./fonts/PlusJakartaSans-Variable.ttf",
  variable: "--font-jakarta",
  weight: "300 700",
  display: "swap",
});

export const metadata: Metadata = {
  title: "CRM HUB | Silverspace Inc.",
  description: "Manager-controlled customer relationship management system by Silverspace Inc.",
  icons: {
    icon: "/silverspace.png",
    apple: "/silverspace.png",
  },
};

const themeBootScript = `
(() => {
  try {
    const savedTheme = localStorage.getItem('salesdashboard-theme') || 'dark';
    document.documentElement.classList.toggle('dark', savedTheme === 'dark');
    document.documentElement.style.colorScheme = savedTheme === 'dark' ? 'dark' : 'light';
  } catch {
    document.documentElement.classList.add('dark');
    document.documentElement.style.colorScheme = 'dark';
  }
  
  // Suppress Appwrite Realtime SDK noise when background tabs disconnect
  const originalConsoleError = console.error;
  console.error = function(...args) {
    if (typeof args[0] === 'string' && args[0].includes('Realtime got disconnected. Reconnect will be attempted')) {
      return;
    }
    originalConsoleError.apply(console, args);
  };
})();
`;

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const theme = await getCrmTheme();
  return (
    <html lang="en" data-crm-theme={theme} className={`${plusJakartaSans.variable} ${bebasNeue.variable}`} suppressHydrationWarning data-scroll-behavior="smooth">
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootScript }} />
      </head>
      <body className="antialiased">
        <Suspense fallback={null}>
          <GlobalLoader />
        </Suspense>
        <AzureMsalProvider>
          <ErrorBoundary>
            <AuthProvider>
              <CrmSecurityGate>
              <QueryProvider>
                <AccessControlProvider>
                  <NotificationProvider>
                    <CrmTheme value={theme}><AppLayout>{children}</AppLayout></CrmTheme>
                    <Toaster />
                  </NotificationProvider>
                </AccessControlProvider>
              </QueryProvider>
              </CrmSecurityGate>
            </AuthProvider>
          </ErrorBoundary>
        </AzureMsalProvider>
      </body>
    </html>
  );
}
