import { isClientExcludedStatus } from '@/lib/utils/client-history';
import type { ClientPaymentUpdate } from '@/lib/types';
import { isRegistrationReceipt, paymentBusinessDate } from '@/lib/utils/target-payment-attribution';

type Payment = {
  branchId: string | null;
  upfrontAmount: number;
  upfrontReceived?: number;
  registrationReceived?: number;
  followupsPayments?: Array<{ status: string; amount: number }>;
  leadAmount: number;
  followupsTotal: number | null;
  followupsBranchAmounts?: Record<string, number>;
  isFollowupOnly?: boolean;
  isReceiptOnly?: boolean;
  leadStatus: string;
};

export function dashboardUpfrontReceipts(updates: ClientPaymentUpdate[], from?: string | null, to?: string | null, isRegistration = false) {
  let amount = 0; let date = ''; let registration = 0;
  for (const [index, update] of updates.entries()) {
    if (update.sourceFollowupId || !['partially_paid', 'fully_paid', 'refunded'].includes(update.status) ||
      typeof update.amount !== 'number' || !Number.isFinite(update.amount)) continue;
    const day = paymentBusinessDate(update.paymentDate || update.createdAt);
    if (!day || (from && day < from.slice(0, 10)) || (to && day > to.slice(0, 10))) continue;
    if (isRegistrationReceipt(isRegistration, index, updates.length, update.status)) {
      date ||= day;
      registration += update.amount;
      continue;
    }
    amount += update.status === 'refunded' ? -Math.abs(update.amount) : update.amount;
    date = day;
  }
  return { amount, date, registration };
}
const wholeDollars = (amount: number) => Math.round(Number.isFinite(amount) ? amount : 0);
export function dashboardPaymentAmounts(record: Payment) {
  const eligible = !record.isFollowupOnly && !isClientExcludedStatus(record.leadStatus);
  const registrationReceipts = record.isReceiptOnly ? [] :
    (record.followupsPayments ?? []).filter(receipt => receipt.status === 'registration');
  const registrations = registrationReceipts.reduce((sum, receipt) => sum + receipt.amount, 0);
  return { total: eligible && !record.isReceiptOnly ? wholeDollars(record.leadAmount || 0) : 0,
    upfront: eligible && Number.isFinite(record.upfrontReceived) ? record.upfrontReceived || 0 : 0,
    followups: (Number.isFinite(record.followupsTotal) ? record.followupsTotal || 0 : 0) - registrations,
    registrationCount: registrationReceipts.length + (record.registrationReceived ? 1 : 0),
    registrations: registrations + (record.registrationReceived || 0),
    count: eligible && !record.isReceiptOnly ? 1 : 0 };
}

/** Uses exactly the same revenue components as the dashboard's company totals.
 * Outstanding pending_amounts are debts, never collected follow-up revenue. */
export function dashboardBranchRevenue(records: Payment[], technical: Array<{ branchId: string | null; amount: number }>, branchIds: string[]) {
  const totals = Object.fromEntries(branchIds.map(id => [id, 0]));
  let unassigned = 0;
  function add(branchId: string | null, amount: number) {
    if (branchId && Object.hasOwn(totals, branchId)) totals[branchId] += amount;
    else unassigned += amount;
  }
  for (const record of records) {
    const amounts = dashboardPaymentAmounts(record);
    add(record.branchId, amounts.upfront);
    let allocated = 0;
    for (const [branchId, amount] of Object.entries(record.followupsBranchAmounts || {})) {
      add(branchId || null, amount); allocated += amount;
    }
    add(record.branchId, amounts.followups - allocated);
  }
  for (const payment of technical) add(payment.branchId, Number(payment.amount) || 0);
  return { totals, unassigned };
}

/** Known company values that the dashboard should offer as filter chips. */
export const KNOWN_COMPANIES = [
  "Silverspace INC",
  "Vizva INC",
  "Flawless-ED",
] as const;
export function normalizeCompanyKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ");
}

function canonicalCompanyName(value: string): string {
  const normalized = normalizeCompanyKey(value);
  const known = KNOWN_COMPANIES.find(
    (company) => normalizeCompanyKey(company) === normalized,
  );
  return known ?? value.trim();
}

function emptyTotals() {
  return { total: 0, upfront: 0, pending: 0, registrations: 0, registrationCount: 0, remaining: 0, count: 0 };
}

export function summarizePayments(records: (Payment & { company: string })[]) {
  const companies = new Map<string, ReturnType<typeof emptyTotals> & { company: string }>();
  const grandTotals = emptyTotals();
  for (const record of records) {
    const company = canonicalCompanyName(record.company || '') || 'Unspecified';
    const key = normalizeCompanyKey(company);
    const row = companies.get(key) ?? { company, ...emptyTotals() };
    const amounts = dashboardPaymentAmounts(record);
    // Receipts on older contracts contribute cash without opening a new balance.
    const remaining = amounts.count
      ? Math.max(0, amounts.total - amounts.upfront - amounts.followups - amounts.registrations)
      : 0;
    for (const target of [row, grandTotals]) {
      target.count += amounts.count;
      target.total += amounts.total;
      target.upfront += amounts.upfront;
      target.pending += amounts.followups;
      target.registrations += amounts.registrations;
      target.registrationCount += amounts.registrationCount;
      target.remaining += remaining;
    }
    companies.set(key, row);
  }
  return { displayRows: [...companies.values()].sort((a, b) => b.total - a.total), grandTotals };
}
