import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { AgentBridgeHost } from '@/components/AgentBridgeHost';
import { DialogHost } from '@/components/Dialog';
import './globals.css';

export const metadata: Metadata = {
  title: 'ScreenFlow Studio',
  description: 'Local-first editor for ScreenFlow Studio recordings.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen">
        {children}
        <AgentBridgeHost />
        <DialogHost />
      </body>
    </html>
  );
}
