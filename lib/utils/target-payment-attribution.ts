import { getPaymentCycleAttribution } from '@/lib/utils/lead-payment-cycle';
import { legacyFollowupMatches } from '@/lib/utils/followup-payment-attribution';
import { getCurrentEasternIsoDate } from '@/lib/utils/eastern-date';

export function targetPaymentRecipient(actorId: unknown, fallbackId: string, contributorIds: Set<string>, creditedId?: unknown) {
  if (typeof creditedId === 'string' && creditedId.trim()) return creditedId.trim();
  return typeof actorId === 'string' && contributorIds.has(actorId) ? actorId : fallbackId;
}

/** Calendar dates stay literal; timestamps are interpreted in business time. */
export function paymentBusinessDate(value: unknown): string {
  if (typeof value !== 'string' || !value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : getCurrentEasternIsoDate(date);
}

/** Index once per report instead of rescanning all receipts for each lead. */
export function paymentsByLead(rows: Record<string, unknown>[]) {
  const groups = new Map<unknown, Record<string, unknown>[]>();
  for (const row of rows) {
    const group = groups.get(row.leadId);
    if (group) group.push(row);
    else groups.set(row.leadId, [row]);
  }
  return groups;
}

/** Updates are newest first. Later payments on a registered client are separate receipts. */
export function isRegistrationReceipt(isRegistration: boolean, index: number, count: number, status: unknown) {
  return isRegistration && index === count - 1 && status === 'fully_paid';
}

/** The summary and drill-down read financial events, never the record's last edit. */
export function targetUpfrontAmounts(input: {
  onNonUpfront?: (agentId: string) => void;
  onRegistration?: (agentId: string, amount: number) => void;
  payment: Record<string, unknown>; lead: Record<string, unknown>;
  from: string; to: string; contributorIds: Set<string>; followups: Record<string, unknown>[];
}) {
  const { payment, lead, contributorIds } = input;
  const cycle = getPaymentCycleAttribution(payment, lead);
  const fallback = cycle.assignedToId || cycle.ownerId || '';
  const from = input.from.slice(0, 10), to = input.to.slice(0, 10);
  const totals = new Map<string, number>();
  let updates: { createdAt?: string; paymentDate?: string; amount?: number; status?: string;
    actorId?: string; sourceFollowupId?: string; note?: string }[] = [];
  try {
    updates = JSON.parse(String(payment.updates ?? payment.updatesJson ?? '[]'));
    updates = Array.isArray(updates) ? updates.filter(update => update && typeof update === 'object') : [];
  } catch { /* Legacy records can have no update history. */ }
  // Non-Upfront earns one closure per cycle, even after later collections.
  const initial = updates.at(-1);
  if (cycle.isNonUpfront || (!cycle.isRegistration && initial?.status === 'non_upfront')) {
    const date = paymentBusinessDate(cycle.closedAt || initial?.createdAt || payment.createdAt || payment.$createdAt);
    const recipient = targetPaymentRecipient(initial?.actorId, fallback, contributorIds);
    if (recipient && date && date >= from && date <= to) input.onNonUpfront?.(recipient);
  }
  const add = (id: string, value: unknown, status?: unknown) => {
    if (value === null || value === undefined) return;
    const raw = Number(value);
    const amount = status === 'refunded' ? -Math.abs(raw) : raw;
    if (id && Number.isFinite(amount) && amount !== 0) totals.set(id, (totals.get(id) ?? 0) + amount);
  };
  // Old mirrors did not carry sourceFollowupId. Match an individual financial
  // event rather than subtracting a lead's whole followup balance from upfront.
  const legacyMirrors = legacyFollowupMatches(updates, input.followups.filter(record => record.leadId === payment.leadId));
  for (const [index, update] of updates.entries()) {
    if (!update || update.sourceFollowupId || legacyMirrors.has(index)) continue;
    const date = paymentBusinessDate(update.paymentDate || update.createdAt);
    if (date && date >= from && date <= to &&
      (update.status === 'partially_paid' || update.status === 'fully_paid' || update.status === 'refunded')) {
      const recipient = targetPaymentRecipient(update.actorId, fallback, contributorIds);
      // Updates are newest first. Only the original receipt earns a closure.
      if (isRegistrationReceipt(cycle.isRegistration, index, updates.length, update.status)) {
        if (payment.status === 'fully_paid' && recipient && Number.isFinite(update.amount) && Number(update.amount) > 0) {
          input.onRegistration?.(recipient, Number(update.amount));
        }
        continue;
      }
      add(recipient, update.amount, update.status);
    }
  }
  const created = paymentBusinessDate(payment.createdAt || payment.$createdAt);
  if (!updates.length && created && created >= from && created <= to &&
    (payment.status === 'partially_paid' || payment.status === 'fully_paid')) {
    try {
      const amount = JSON.parse(String(payment.paymentPlan ?? payment.paymentPlanJson ?? '{}')).upfrontAmount;
      if (!cycle.isRegistration) add(fallback, amount);
      if (cycle.isRegistration && payment.status === 'fully_paid' && fallback && Number.isFinite(amount) && amount > 0) {
        input.onRegistration?.(fallback, amount);
      }
    } catch { /* No plan amount. */ }
  }
  return totals;
}
