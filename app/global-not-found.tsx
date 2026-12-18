import type { Metadata } from 'next';
import Image from 'next/image';
import localFont from 'next/font/local';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import './globals.css';
import styles from './global-not-found.module.css';

const jakarta = localFont({ src: './fonts/PlusJakartaSans-Variable.ttf', weight: '300 700' });

export const metadata: Metadata = {
  title: '404 · Page not found | CRM HUB',
  icons: { icon: '/silverspace.png', apple: '/silverspace.png' },
};

export default function GlobalNotFound() {
  return (
    <html lang="en" className="dark">
      <body className={jakarta.className}>
        <main className={styles.sky}>
          <div className={styles.stars} aria-hidden="true" />
          <div className={styles.horizon} aria-hidden="true" />
          <header className="flex items-center justify-center gap-3 px-6 py-6 text-base font-bold tracking-wide sm:px-10 sm:py-8">
            <span className={styles.logo}>
              <Image src="/silverspace.png" alt="Silverspace" width={36} height={36} loading="eager" />
              <Image src="/vizva.png" alt="Vizva" width={36} height={36} loading="eager" />
            </span>
            CRM HUB
          </header>
          <div className="flex flex-1 flex-col items-center justify-center px-5 pt-8 pb-[max(7rem,18svh)] text-center">
            <div className={styles.code} aria-hidden="true">
              <span>4</span>
              <div className={styles.planet} />
              <span>4</span>
            </div>
            <h1 className="mt-10 text-3xl font-bold tracking-tight sm:text-5xl" style={{ fontFamily: 'inherit' }}>
              <span className="sr-only">404 · </span>Page not found
            </h1>
            <p className="mt-4 max-w-sm text-sm leading-6 text-slate-300 sm:text-base sm:leading-7">
              Check the address or sign in to CRM HUB.
              <br />Need access? Contact your administrator.
            </p>
            <Link href="/login" className={styles.signIn}>
              Go to sign in <ArrowRight size={18} aria-hidden="true" />
            </Link>
          </div>
        </main>
      </body>
    </html>
  );
}
