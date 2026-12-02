"use client";

import { CrmSelect } from '@/components/ui/crm-select';

import { useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/use-toast";
import {
  listTeamLeadsForTarget,
  listMonthlyTargets,
  upsertMonthlyTeamTarget,
} from "@/lib/services/target-report-service";
import type { TeamLeadOption } from "@/app/actions/monthly-targets";
import { formatTargetValue } from "@/lib/utils/monthly-target";
import type { MonthlyTarget, MonthlyTargetMetric, User } from "@/lib/types";
import { formatMonthKey } from "@/lib/utils/month-key";
import { TlSplitForm } from "./tl-split-form";

interface AdminTargetFormProps {
  user: User;
  monthKey: string;
  onSaved: () => void;
}

export function AdminTargetForm({ user, monthKey, onSaved }: AdminTargetFormProps) {
  const [teamLeads, setTeamLeads] = useState<TeamLeadOption[]>([]);
  const [teamLeadId, setTeamLeadId] = useState<string>("");
  const [existingTargets, setExistingTargets] = useState<Record<string, MonthlyTarget>>({});
  const [metric, setMetric] = useState<MonthlyTargetMetric>("amount");
  const [amount, setAmount] = useState<string>("");
  const [note, setNote] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const { toast } = useToast();

  // Fetch team leads + saved targets when (user, month) changes. Uses a
  // data-fetching effect that writes to state inside an async callback —
  // this is the pattern the rest of the codebase uses for similar
  // service-loaded lists.
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setLoaded(false);
      setTeamLeadId("");
      setAmount("");
      setMetric("amount");
      setNote("");
    });
    void (async () => {
      try {
        const [tls, targets] = await Promise.all([
          listTeamLeadsForTarget({ actorId: user.$id }),
          listMonthlyTargets({ actorId: user.$id, monthKey }),
        ]);
        if (cancelled) return;
        setTeamLeads(tls);
        const map: Record<string, MonthlyTarget> = {};
        for (const t of targets) map[t.teamLeadId] = t;
        setExistingTargets(map);
        setLoaded(true);
      } catch (err) {
        if (cancelled) return;
        toast({
          variant: "destructive",
          title: "Failed to load team leads",
          description: err instanceof Error ? err.message : String(err),
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user.$id, monthKey, toast]);

  const handleSelect = (id: string) => {
    setTeamLeadId(id);
    const existing = existingTargets[id];
    setAmount(existing ? String(existing.totalAmount) : "");
    setMetric(existing?.metric ?? "amount");
    setNote(existing?.note ?? "");
  };

  const formattedTargets = useMemo(() => {
    return Object.entries(existingTargets).map(([id, target]) => {
      const lead = teamLeads.find((t) => t.$id === id);
      return { id, name: lead?.name ?? id, target };
    });
  }, [existingTargets, teamLeads]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!teamLeadId) {
      toast({ variant: "destructive", title: "Pick a team lead first" });
      return;
    }
    const value = Number(amount);
    if (!amount.trim() || !Number.isSafeInteger(value) || value < 0) {
      toast({ variant: "destructive", title: metric === "closures" ? "Enter a whole number of closures" : "Enter a valid amount" });
      return;
    }
    try {
      setSaving(true);
      const saved = await upsertMonthlyTeamTarget({
        actorId: user.$id,
        teamLeadId,
        monthKey,
        totalAmount: value,
        metric,
        note: note.trim() === "" ? null : note.trim(),
      });
      toast({ title: "Target saved" });
      setExistingTargets(previous => ({ ...previous, [saved.teamLeadId]: saved }));
      onSaved();
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Failed to save target",
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Set Team Target — {formatMonthKey(monthKey)}</CardTitle>
        <p className="text-xs text-muted-foreground">
          Sets the team target for the month. The TL then splits the target across their
          agents on the report page.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1.4fr_1fr_2fr_auto]">
          <div className="space-y-1">
            <label className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Team lead
            </label>
            <CrmSelect
              className="flex h-10 w-full rounded-md border border-input bg-background pl-3 pr-8 py-2 text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
              value={teamLeadId}
              onChange={(e) => handleSelect(e.target.value)}>
              <option value="">Choose team lead</option>
              {teamLeads.length === 0 ? (
                <option value="__none" disabled>
                  {loaded ? "No team leads found" : "Loading…"}
                </option>
              ) : (
                teamLeads.map((tl) => (
                  <option key={tl.$id} value={tl.$id}>
                    {tl.name}
                  </option>
                ))
              )}
            </CrmSelect>
          </div>
          <div className="space-y-1">
            <label htmlFor="team-target-metric" className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Target by
            </label>
            <CrmSelect
              id="team-target-metric"
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              value={metric}
              onChange={(event) => {
                const nextMetric = event.target.value as MonthlyTargetMetric;
                const existing = existingTargets[teamLeadId];
                setMetric(nextMetric);
                setAmount(existing && (existing.metric ?? "amount") === nextMetric ? String(existing.totalAmount) : "");
              }}
            >
              <option value="amount">Amount collected</option>
              <option value="closures">Closed leads</option>
            </CrmSelect>
          </div>
          <div className="space-y-1">
            <label htmlFor="team-target-value" className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              {metric === "closures" ? "Closed leads" : "Amount collected ($)"}
            </label>
            <Input
              id="team-target-value"
              type="number"
              required
              inputMode="numeric"
              min={0}
              step={1}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Note
            </label>
            <Input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional context for the TL"
            />
          </div>
          <div className="flex items-end">
            <Button type="submit" disabled={saving || !teamLeadId}>
              {saving ? "Saving…" : existingTargets[teamLeadId] !== undefined ? "Update" : "Save"}
            </Button>
          </div>
        </form>

        {existingTargets[teamLeadId] && (existingTargets[teamLeadId].metric ?? "amount") !== metric && (
          <p className="text-xs text-amber-700 dark:text-amber-400">
            Changing the target type requires a new agent split.
          </p>
        )}

        {formattedTargets.length > 0 ? (
          <div className="rounded-md border">
            <div className="border-b px-3 py-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Existing targets for {formatMonthKey(monthKey)}
            </div>
            <ul className="divide-y text-sm">
              {formattedTargets.map((row) => (
                <li key={row.id} className="flex items-center justify-between px-3 py-2">
                  <span>{row.name}</span>
                  <span className="font-medium tabular-nums">
                    {formatTargetValue(row.target.totalAmount, row.target.metric)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            No targets set for this month yet.
          </p>
        )}
      </CardContent>
      {teamLeadId ? (
        <div className="border-t">
            <TlSplitForm
              key={`${monthKey}:${teamLeadId}:${existingTargets[teamLeadId]?.updatedAt ?? ""}`}
              user={user} monthKey={monthKey} teamLeadId={teamLeadId} onSaved={onSaved} />
        </div>
      ) : null}
    </Card>
  );
}
