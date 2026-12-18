'use client';

import { createContext, useContext } from 'react';

export const CrmTheme = createContext<'classic' | 'christmas'>('classic');

export function DashboardGreeting({ name }: { name: string }) {
  const festive = useContext(CrmTheme) === 'christmas';
  return (
    <p className="dashboard-greeting text-muted-foreground mt-1">
      {festive ? `Merry Christmas, ${name}!` : `Welcome back, ${name}`}
    </p>
  );
}
