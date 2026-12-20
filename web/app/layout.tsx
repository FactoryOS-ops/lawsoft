import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '@fontsource-variable/anek-latin';
import '@fontsource-variable/anek-kannada';
import './globals.css';

export const metadata: Metadata = { title: 'LawSoft', description: 'Cases, hearings and clients for a law firm', icons: { icon: '/icon.svg', apple: '/icon-192.png' }, robots: { index: false } };
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: '#3b2a78' };
export default function Layout({ children }: { children: ReactNode }) { return <html lang="en"><body>{children}</body></html>; }
