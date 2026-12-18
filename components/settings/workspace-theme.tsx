'use client';

import { useContext, useTransition } from 'react';
import { LayoutDashboard, TreePine } from 'lucide-react';
import { saveCrmTheme } from '@/app/actions/crm-theme';
import { CrmTheme } from '@/components/crm-theme';
import { useToast } from '@/components/ui/use-toast';

export function WorkspaceTheme() {
  const current = useContext(CrmTheme);
  const [pending, startTransition] = useTransition();
  const { toast } = useToast();

  return (
    <fieldset disabled={pending} className="space-y-2 border-t pt-4">
      <legend className="float-left w-full text-sm font-semibold">CRM theme for everyone</legend>
      <p className="clear-both text-xs text-muted-foreground">
        Applies to Sales and Resume on the next refresh. Everyone keeps their own light or dark mode.
      </p>
      <div className="grid grid-cols-2 gap-2">
        {(['classic', 'christmas'] as const).map(theme => {
          const active = theme === current;
          const Icon = theme === 'classic' ? LayoutDashboard : TreePine;
          return (
            <button key={theme} type="button" aria-pressed={active}
              className={`flex h-11 items-center justify-center gap-2 rounded-full border text-sm font-medium capitalize disabled:opacity-60 ${active ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}
              onClick={() => {
                if (active) return;
                startTransition(async () => {
                  try {
                    await saveCrmTheme(theme);
                    toast({ title: 'CRM theme saved' });
                  } catch {
                    toast({ title: 'Could not save the CRM theme. Please retry.', variant: 'destructive' });
                  }
                });
              }}>
              <Icon size={16} aria-hidden />{theme}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
