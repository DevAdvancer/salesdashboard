import { easternDayBounds } from '@/lib/utils/reporting-period';
import { getFollowupsPaymentAmount } from "@/lib/utils/followups-payment-amount";
import { Query } from "node-appwrite";
import { COLLECTIONS, DATABASE_ID } from "@/lib/constants/appwrite";
import { listAllDocuments } from "@/lib/server/appwrite-pagination";

import type { createAdminClient } from "@/lib/server/appwrite";
import { readReconciledPaymentDocuments } from "@/lib/server/client-payment-reconciliation";
import { dashboardPaymentAmounts, dashboardUpfrontReceipts, summarizePayments } from "@/lib/utils/dashboard-branch-revenue";
import { paymentBusinessDate, paymentsByLead } from "@/lib/utils/target-payment-attribution";
import { followupPaymentRecipient } from "@/lib/utils/followup-payment-attribution";
import { latestPaymentIdsByLead } from "@/lib/utils/lead-payment-cycle";
import { escapeEmailHtml } from "@/lib/utils/crm-email-template";
import type { ClientPaymentPlan } from "@/lib/types";

const currencyFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

type AgentStats = {
  leadsClosedCount: number;
  followupsCount: number;
  revenueTotal: number;
  registrations: number;
  registrationCount: number;
};
type Databases = Awaited<ReturnType<typeof createAdminClient>>["databases"];
type LeadRow = { $id: string; ownerId: string; assignedToId?: string; data: string; status: string; closedAt?: string; $updatedAt: string };
type PaymentRow = { $id: string; leadId: string; createdAt?: string; $createdAt: string; paymentPlan?: string; paymentPlanJson?: string; updates?: string };

function parseFields(value?: string) {
  try { return JSON.parse(value || "{}") ?? {}; } catch { return {}; }
}

/** Read-only. Delivery and scheduling are handled by the authorized cron route. */
export async function buildDailyReport(databases: Databases, todayKey: string) {
  const { from: startIso, to: endIso } = easternDayBounds(todayKey, todayKey);

  // Fetch leads generated today
  const createdLeads = await listAllDocuments<LeadRow>({
    databases,
    databaseId: DATABASE_ID,
    collectionId: COLLECTIONS.LEADS,
    queries: [
      Query.greaterThanEqual("$createdAt", startIso),
      Query.lessThanEqual("$createdAt", endIso),
    ],
    pageLimit: 100,
    maxPages: 500,
  });

  // Fetch leads closed today
  const closedLeads = await listAllDocuments<LeadRow>({
    databases,
    databaseId: DATABASE_ID,
    collectionId: COLLECTIONS.LEADS,
    queries: [
      Query.equal("isClosed", true),
      Query.greaterThanEqual("$updatedAt", startIso),
    ],
    pageLimit: 100,
    maxPages: 500,
  });
  const validClosed = closedLeads.filter(lead => paymentBusinessDate(lead.closedAt ?? lead.$updatedAt) === todayKey);

  // Follow-ups today
  const followupQueries = [
    Query.greaterThanEqual("date", todayKey),
    Query.lessThanEqual("date", todayKey)
  ];
  const followupsDocs = await listAllDocuments<Record<string, unknown>>({
    databases,
    databaseId: DATABASE_ID,
    collectionId: COLLECTIONS.PREVIOUS_FOLLOWUPS_PAYMENTS,
    queries: followupQueries,
    pageLimit: 100,
    maxPages: 500,
  });


  const paymentDocs = await readReconciledPaymentDocuments(databases, await listAllDocuments<PaymentRow>({
    databases, databaseId: DATABASE_ID, collectionId: COLLECTIONS.CLIENT_PAYMENTS,
    queries: [Query.greaterThanEqual("updatedAt", startIso)],
  }));
  const leads = new Map(validClosed.map(lead => [lead.$id, lead]));
  const ids = [...new Set([...paymentDocs, ...followupsDocs].map(doc => String(doc.leadId || ""))
    .filter(id => id && !leads.has(id) && !id.startsWith("manual_followup:")))];
  for (let i = 0; i < ids.length; i += 100) {
    const docs = await listAllDocuments<LeadRow>({
      databases, databaseId: DATABASE_ID, collectionId: COLLECTIONS.LEADS,
      queries: [Query.equal("$id", ids.slice(i, i + 100))],
    });
    for (const doc of docs) leads.set(doc.$id, doc);
  }

  const generatedMap = new Map<string, number>();
  for (const lead of createdLeads) {
    const creator = parseFields(lead.data).creatorId || lead.ownerId;
    if (creator && creator !== "unassigned") generatedMap.set(creator, (generatedMap.get(creator) || 0) + 1);
  }

  const agentStats = new Map<string, AgentStats>();
  function agent(id?: string) {
    const key = id || "unassigned";
    const stat = agentStats.get(key) ?? { leadsClosedCount: 0, followupsCount: 0, revenueTotal: 0, registrations: 0, registrationCount: 0 };
    agentStats.set(key, stat);
    return stat;
  }
  for (const lead of validClosed) agent(lead.assignedToId || lead.ownerId).leadsClosedCount++;

  const records: Parameters<typeof summarizePayments>[0] = [];
  const byLead = paymentsByLead(followupsDocs);
  const latest = latestPaymentIdsByLead(paymentDocs);
  const receipt = (doc: Record<string, unknown>) => ({ status: String(doc.status), amount: getFollowupsPaymentAmount(doc) });
  for (const doc of paymentDocs) {
    const lead = leads.get(doc.leadId);
    const data = parseFields(lead?.data);
    const plan: ClientPaymentPlan = parseFields(doc.paymentPlan ?? doc.paymentPlanJson);
    const received = dashboardUpfrontReceipts(JSON.parse(doc.updates || "[]"), todayKey, todayKey, plan.paymentType === "registration");
    const closed = paymentBusinessDate(plan.closure?.closedAt || doc.createdAt || lead?.closedAt || doc.$createdAt);
    const isReceiptOnly = closed !== todayKey;
    if (isReceiptOnly && !received.amount && !received.registration) continue;
    // Associate each follow-up with at most one contract. Older contracts
    // report today's follow-ups separately without reopening their balance.
    const attached = !isReceiptOnly && latest.get(doc.leadId) === doc.$id
      ? (byLead.get(doc.leadId) ?? []).map(receipt) : [];
    if (attached.length) byLead.delete(doc.leadId);
    const record = {
      company: String(data.company || ""), leadStatus: lead?.status || "", branchId: null,
      leadAmount: Number(plan.closure?.leadAmount ?? data.leadAmount ?? data.totalAmount ?? data.amount) || 0,
      upfrontAmount: plan.upfrontAmount, upfrontReceived: received.amount, registrationReceived: received.registration,
      isReceiptOnly, followupsPayments: attached, followupsTotal: attached.reduce((sum, row) => sum + row.amount, 0),
    };
    records.push(record);
    const stat = agent(plan.closure?.assignedToId || plan.closure?.ownerId || lead?.assignedToId || lead?.ownerId);
    stat.revenueTotal += dashboardPaymentAmounts(record).upfront;
    if (received.registration) {
      stat.registrations += received.registration;
      stat.registrationCount++;
    }
  }
  for (const doc of followupsDocs) {
    const lead = leads.get(String(doc.leadId));
    const stat = agent(followupPaymentRecipient(doc, lead));
    const payment = receipt(doc);
    if (payment.status === "registration") {
      stat.registrationCount++;
      stat.registrations += payment.amount;
    } else {
      stat.followupsCount++;
      stat.revenueTotal += payment.amount;
    }
    if (byLead.has(doc.leadId)) records.push({
      company: String(doc.company || parseFields(lead?.data).company || ""), leadStatus: "", branchId: null,
      isFollowupOnly: true, leadAmount: 0, upfrontAmount: 0, followupsPayments: [payment], followupsTotal: payment.amount,
    });
  }
  const usersMap = new Map<string, string>([["unassigned", "Unassigned"]]);
  const users = [...new Set([...generatedMap.keys(), ...agentStats.keys()])].filter(id => id !== "unassigned");
  for (let i = 0; i < users.length; i += 100) {
    const docs = await listAllDocuments<{ $id: string; name: string }>({
      databases, databaseId: DATABASE_ID, collectionId: COLLECTIONS.USERS,
      queries: [Query.equal("$id", users.slice(i, i + 100)), Query.select(["$id", "name"])],
    });
    for (const doc of docs) usersMap.set(doc.$id, escapeEmailHtml(doc.name || "Unknown"));
  }
  const { displayRows, grandTotals } = summarizePayments(records);
  const techPayments = await listAllDocuments<{ amount: number }>({
    databases,
    databaseId: DATABASE_ID,
    collectionId: COLLECTIONS.TECHNICAL_PAYMENTS,
    queries: [Query.greaterThanEqual("createdAt", startIso), Query.lessThanEqual("createdAt", endIso)],
    pageLimit: 100,
    maxPages: 500,
  });
  const techTotal = techPayments.reduce((sum: number, p) => sum + (Number(p.amount) || 0), 0);

  return renderDailyReport({ todayKey, generatedMap, usersMap, agentStats, displayRows, grandTotals, techTotal });
}

function renderDailyReport({ todayKey, generatedMap, usersMap, agentStats, displayRows, grandTotals, techTotal }: ReturnType<typeof summarizePayments> & {
  todayKey: string; generatedMap: Map<string, number>; usersMap: Map<string, string>;
  agentStats: Map<string, AgentStats>; techTotal: number;
}) {
  const money = (value: number) => currencyFormatter.format(value);
  const registrationLabel = (row: { registrationCount: number; registrations: number }) =>
    `${row.registrationCount} · ${money(row.registrations)}`;
  const revenue = grandTotals.upfront + grandTotals.pending + techTotal;
  let html = `<table cellspacing="0" style="text-align:left">
    <tr><th>Registrations (count · amount)</th><th>Total Revenue (excluding registrations)</th></tr>
    <tr style="font-size:20px;font-weight:bold"><td style="color:#c4b5fd">${registrationLabel(grandTotals)}</td>
    <td style="color:#4ade80">${money(revenue)}</td></tr></table>`;
  html += `<h3>Leads Generated Today</h3>`;
  if (generatedMap.size === 0) {
    html += `<p>No leads generated today.</p>`;
  } else {
    html += `<table border="1" cellpadding="5" cellspacing="0" style="border-collapse: collapse;">
      <tr><th>Agent / TL</th><th>Leads Generated</th></tr>`;
    for (const [agentId, count] of generatedMap.entries()) {
      html += `<tr><td>${usersMap.get(agentId) || 'Unknown'}</td><td>${count}</td></tr>`;
    }
    html += `</table>`;
  }

  html += `<h3>Agent Performance Today</h3>`;
  if (agentStats.size === 0) {
    html += `<p>No leads closed or follow-ups collected today.</p>`;
  } else {
    html += `<table border="1" cellpadding="5" cellspacing="0" style="border-collapse: collapse;">
      <tr><th>Agent / TL</th><th>Follow-ups / Leads Closed</th><th>Registrations</th><th>Upfront &amp; Follow-ups</th></tr>`;
    for (const [agentId, stat] of agentStats.entries()) {
      html += `<tr>
        <td>${usersMap.get(agentId) || 'Unknown'}</td>
        <td style="text-align: center;">${stat.followupsCount} / ${stat.leadsClosedCount}</td>
        <td style="text-align:right;color:#c4b5fd">${registrationLabel(stat)}</td>
        <td style="text-align: right;">${money(stat.revenueTotal)}</td>
      </tr>`;
    }
    html += `</table>`;
  }


  html += `<h3>Payments by company</h3>`;
  html += `<table cellspacing="0" style="text-align:right">
    <tr><th>Company</th><th>Records</th><th>Contract value</th><th>Registrations</th><th>Upfront</th>
    <th>Follow-ups, BGC &amp; other</th><th>Remaining</th></tr>`;
  for (const row of [...displayRows, { company: "Grand total", ...grandTotals }]) {
    html += `<tr style="font-weight:${row.company === "Grand total" ? "bold" : "normal"}">
      <td style="text-align:left">${escapeEmailHtml(row.company)}</td><td>${row.count}</td><td>${money(row.total)}</td>
      <td style="color:#c4b5fd;white-space:nowrap">${registrationLabel(row)}</td><td>${money(row.upfront)}</td>
      <td>${money(row.pending)}</td><td style="color:#fbbf24">${money(row.remaining)}</td></tr>`;
  }
  html += `<tr><td colspan="6" style="text-align:left">Technical paid (Assessments &amp; Interviews)</td><td>${money(techTotal)}</td></tr>
    <tr style="font-weight:bold;color:#4ade80"><td colspan="6" style="text-align:left">Total Revenue (excluding registrations)</td>
    <td>${money(revenue)}</td></tr></table>
    <p>Registration fees reduce the remaining contract balance. Revenue includes upfront receipts, follow-ups, BGC, other collections and technical payments.</p>`;
  return { subject: `Daily Report Summary - ${todayKey}`, html };
}
