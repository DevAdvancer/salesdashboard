import { Query, type Databases } from 'node-appwrite';
import { COLLECTIONS, DATABASE_ID } from '@/lib/constants/appwrite';
import type { MonthlyTargetMetric } from '@/lib/types';
import { formatTargetValue, monthlyTargetAssignmentGroup } from '@/lib/utils/monthly-target';
import { sendNotificationEmail } from '@/lib/server/email-service';
import { listAllDocuments } from '@/lib/server/appwrite-pagination';
import { getReportEmails } from '@/lib/server/report-email-settings';
import { readTargetMonthBound } from '@/lib/server/reporting-calendar';
import { calendarMonthWindow } from '@/lib/utils/reporting-period';
import { targetReportEmailDates, targetReportEmailSubject } from '@/lib/utils/target-report-email';

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}

export type TeamTargetSplit = { agentId: string; name: string; amount: number };

/**
 * One email per team. Only people with a target are listed. Whatever the team
 * lead has not split (plus any personal target) appears under the team lead.
 */
export function buildTeamTargetEmail(input: {
  teamLeadId: string; teamLeadName: string; monthKey: string; metric?: MonthlyTargetMetric;
  total: number; dates: string; splits: TeamTargetSplit[];
}) {
  const format = (value: number) => formatTargetValue(value, input.metric);
  const given = input.splits.filter(split => split.amount > 0);
  const personal = given.find(split => split.agentId === input.teamLeadId)?.amount ?? 0;
  const agents = given.filter(split => split.agentId !== input.teamLeadId).sort((a, b) => a.name.localeCompare(b.name));
  const unsplit = Math.max(0, input.total - given.reduce((sum, split) => sum + split.amount, 0));
  const leadAmount = personal + unsplit;
  const leadNote = unsplit > 0 ? (personal > 0 ? `${format(personal)} personal + ${format(unsplit)} not split yet` : 'Not split yet') : 'Personal target';

  const rows = [
    ...(leadAmount > 0 ? [{ name: `${input.teamLeadName} (Team Lead)`, amount: leadAmount, note: leadNote }] : []),
    ...agents.map(agent => ({ name: agent.name, amount: agent.amount, note: '' })),
  ];
  const subject = `${targetReportEmailSubject(input.monthKey)} - ${input.teamLeadName}'s team`;
  const html = `<p>Hello team,</p><p>Here is this month's sales target for ${escapeHtml(input.teamLeadName)}'s team. Team target: <strong>${format(input.total)}</strong>.</p>`
    + '<table><thead><tr><th>Name</th><th>Target</th><th>Note</th></tr></thead><tbody>'
    + rows.map(row => `<tr><td>${escapeHtml(row.name)}</td><td>${format(row.amount)}</td><td>${escapeHtml(row.note)}</td></tr>`).join('')
    + `</tbody></table><p>${input.dates}</p><p>This is an automated CRM notification. Please do not reply.</p>`;
  const text = [`Hello team,`, ``, `Team target for ${input.teamLeadName}'s team: ${format(input.total)}`, ``,
    ...rows.map(row => `- ${row.name}: ${format(row.amount)}${row.note ? ` (${row.note})` : ''}`), ``, input.dates].join('\n');
  return { subject, html, text, ccAgentIds: agents.map(agent => agent.agentId) };
}

type TargetDoc = { $id: string; teamLeadId: string; teamLeadName?: string | null; monthKey: string; totalAmount: number; metric?: string; assignmentGroupId?: string | null };
type UserDoc = { $id: string; name?: string; email?: string; isActive?: boolean; department?: string };

/**
 * Email every team whose target or split changed in [from, to] (the previous
 * Eastern day). To: the team lead. CC: everyone given a target and the
 * Settings report recipients. A failure for one team never stops the others.
 */
export async function sendDailyTeamTargetEmails(databases: Databases, window: { from: string; to: string }) {
  const targets = await listAllDocuments<TargetDoc>({ databases, databaseId: DATABASE_ID, collectionId: COLLECTIONS.MONTHLY_TARGETS,
    queries: [Query.between('updatedAt', window.from, window.to), Query.orderAsc('$id')], pageLimit: 100, requireComplete: true });
  if (!targets.length) return { teams: 0, sent: 0, skipped: 0, failed: 0 };

  const reportEmails = await getReportEmails(databases as Parameters<typeof getReportEmails>[0]);
  let sent = 0, skipped = 0, failed = 0;
  for (const target of targets) {
    try {
      const splits = (await listAllDocuments<{ agentId: string; agentName?: string; amount: number }>({ databases, databaseId: DATABASE_ID,
        collectionId: COLLECTIONS.MONTHLY_TARGET_ASSIGNMENTS, pageLimit: 200, requireComplete: true,
        queries: [Query.equal('monthlyTargetId', monthlyTargetAssignmentGroup({ $id: target.$id, assignmentGroupId: target.assignmentGroupId ?? null }))] }))
        .map(row => ({ agentId: String(row.agentId), agentName: row.agentName, amount: Number(row.amount) || 0 }));
      const ids = [...new Set([target.teamLeadId, ...splits.map(split => split.agentId)])];
      const users = new Map((await databases.listDocuments(DATABASE_ID, COLLECTIONS.USERS, [
        Query.equal('$id', ids), Query.select(['$id', 'name', 'email', 'isActive', 'department']), Query.limit(ids.length),
      ])).documents.map(doc => [doc.$id, doc as unknown as UserDoc]));
      const lead = users.get(target.teamLeadId);
      if (!lead?.email || lead.isActive === false || lead.department === 'resume') { skipped++; continue; }

      const period = await readTargetMonthBound(target.monthKey) ?? calendarMonthWindow(target.monthKey);
      const mail = buildTeamTargetEmail({
        teamLeadId: target.teamLeadId, teamLeadName: lead.name || target.teamLeadName || 'Team Lead', monthKey: target.monthKey,
        metric: target.metric === 'closures' ? 'closures' : 'amount', total: Number(target.totalAmount) || 0,
        dates: targetReportEmailDates(period),
        // Inactive people stay listed; sendNotificationEmail leaves them out of CC.
        splits: splits.map(split => ({ ...split, name: users.get(split.agentId)?.name || split.agentName || split.agentId })),
      });
      const cc = [...mail.ccAgentIds.map(id => users.get(id)?.email).filter((email): email is string => Boolean(email)), ...reportEmails];
      const result = await sendNotificationEmail({ to: lead.email, cc: cc.join(','), subject: mail.subject, html: mail.html, text: mail.text });
      if (result) sent++; else failed++;
    } catch (error) {
      failed++;
      console.error('[monthly-targets] Team target email failed', { targetId: target.$id, error });
    }
  }
  return { teams: targets.length, sent, skipped, failed };
}
