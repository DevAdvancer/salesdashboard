import { createHash, randomUUID } from "node:crypto";
import { Permission, Query, Role } from "node-appwrite";
import { createAdminClient } from "@/lib/server/appwrite";
import { getAuthenticatedUserDoc } from "@/lib/server/current-user";
import { listAllDocuments } from "@/lib/server/appwrite-pagination";
import { getLinkedinAccountUsage } from "@/lib/server/linkedin-account-usage";
import { COLLECTIONS, DATABASE_ID } from "@/lib/constants/appwrite";
import { listMyLinkedinAccountsAction } from "@/app/actions/linkedin/accounts";
import { createLinkedinRequestAction } from "@/app/actions/linkedin/requests";
import { logAuditAction, assertAccessibleLinkedinAccount, sameLinkedinCompany } from "@/app/actions/linkedin/shared";
import { getCurrentEasternIsoDate } from "@/lib/utils/eastern-date";
import { normalizeProfileUrl, sameProfile } from "@/lib/utils/linkedin-extension-url";
import { isWithdrawnLinkedinRequest } from "@/lib/utils/linkedin-request-state";
import { getLinkedinRequestDateFilterValue } from "@/lib/utils/linkedin-request-dates";
import { canUseLinkedinExtension, LinkedinExtensionError, projectExtensionHistory } from "./linkedin-extension-policy";
import type { LinkedinAccount, LinkedinRequest } from "@/lib/types";
import type { ExtensionBootstrap, ExtensionCheck, ExtensionRecord, ExtensionState } from "@/lib/types/linkedin-extension";
import { findProtectedLinkedinLead, LinkedinLeadProtectionError, requestBlocksLinkedinProfile } from '@/lib/server/linkedin-lead-protection';
import { ProfileReadBudgetError } from '@/lib/server/lead-profile-index';
import { hasLinkedinConversationAccess } from '@/lib/server/linkedin-conversation-access';
import { stageLinkedinInvitation } from '@/lib/server/linkedin-conversation-storage';
import { LINKEDIN_INVITATION_TEXT_LIMIT } from '@/lib/types/linkedin-conversation';

type Databases = Awaited<ReturnType<typeof createAdminClient>>["databases"];

async function context() {
  const { databases } = await createAdminClient();
  // Extension eligibility and mutations must use current assignments/usage, not a two-hour cache.
  for (const collection of [COLLECTIONS.USERS, COLLECTIONS.LINKEDIN_ACCOUNTS,
    COLLECTIONS.ATTENDANCE, COLLECTIONS.LINKEDIN_REQUESTS]) {
    databases.clearReadCacheForCollection(collection);
  }
  const actor = await getAuthenticatedUserDoc().catch(() => {
    throw new LinkedinExtensionError(401, "Sign in to CRM in the connected tab, then retry.");
  });
  if (!canUseLinkedinExtension(actor)) throw new LinkedinExtensionError(403, "Your CRM role or department cannot use LinkedIn Requests.");
  return { actor, databases, today: getCurrentEasternIsoDate() };
}

async function usage(databases: Databases, account: LinkedinAccount, today: string) {
  const used = await getLinkedinAccountUsage(databases, account.$id, `${today}T00:00:00.000Z`);
  const limit = typeof account.connectionLimit === "number" && Number.isFinite(account.connectionLimit)
    ? Math.max(0, Math.floor(account.connectionLimit)) : null;
  return { used, limit, remaining: limit === null ? null : Math.max(0, limit - used) };
}

function projectAccount(account: LinkedinAccount) {
  return { id: account.$id, name: account.idName, company: account.company,
    type: account.accountType, connectionLimit: account.connectionLimit ?? null };
}

export async function bootstrapLinkedinExtension(): Promise<ExtensionBootstrap> {
  const { actor, databases, today } = await context();
  const accounts = await listMyLinkedinAccountsAction({ currentUserId: actor.$id });
  return { user: { id: actor.$id, name: actor.name }, today,
    conversationsBeta: Boolean(await hasLinkedinConversationAccess(databases, actor)),
    accounts: await Promise.all(accounts.map(async account => ({ ...projectAccount(account),
      ...await usage(databases, account, today) }))) };
}

async function previewProtectedLead(databases: Databases, targetUrl: string) {
  const read = () => findProtectedLinkedinLead(databases, targetUrl, undefined, { preview: true });
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof ProfileReadBudgetError) || error.reason !== 'appwrite-unavailable') throw error;
    await new Promise(resolve => setTimeout(resolve, 250));
    return read();
  }
}

async function inspect(input: { accountId: string; targetUrl: string }, recording = false) {
  const { actor, databases, today } = await context();
  let targetUrl: string;
  try { targetUrl = normalizeProfileUrl(input.targetUrl); }
  catch (error) { throw new LinkedinExtensionError(400, error instanceof Error ? error.message : "Invalid profile URL."); }
  const account = await assertAccessibleLinkedinAccount(databases, actor.$id, input.accountId)
    .catch(() => { throw new LinkedinExtensionError(403, "This account is no longer assigned or delegated to you."); });
  if (!account.isActive) throw new LinkedinExtensionError(409, "This LinkedIn account is inactive. Choose another account.");
  // Filter on the server before pagination; exact normalization still rejects neighboring slugs.
  const queryRecords = (targeted: boolean) => listAllDocuments<LinkedinRequest>({
    databases, databaseId: DATABASE_ID, collectionId: COLLECTIONS.LINKEDIN_REQUESTS,
    queries: [
      ...(targeted ? [Query.contains("targetUrl", new URL(targetUrl).pathname)] : []), Query.orderDesc("$createdAt")],
  });
  const companyPromise = queryRecords(true).catch(error => {
    // Older Appwrite deployments may not support string contains. Preserve legacy matching.
    if ((error as { code?: number }).code === 400) return queryRecords(false);
    throw error;
  });
  const [companyRecords, quota, checkedLead] = await Promise.all([
    companyPromise, usage(databases, account, today), recording ? null : previewProtectedLead(databases, targetUrl),
  ]);
  const records = companyRecords.filter(record => sameProfile(record.targetUrl, targetUrl) &&
    sameLinkedinCompany(record.company, account.company));
  // A new create is checked again by withLeadHistory while holding the distributed
  // profile lock. That is the authoritative check; doing the full scan before
  // acquiring that lock only repeats the work and cannot prevent a racing lead.
  // Existing/resend responses still inspect the lead to report accurate state.
  const existingLead = recording && records.length ? await findProtectedLinkedinLead(databases, targetUrl) : checkedLead;
  const blocking = await Promise.all(records.map(async record => ({ record, blocks: await requestBlocksLinkedinProfile(databases,record) })));
  const active = (blocking.find(item => item.blocks && item.record.status === "accepted") ||
    blocking.find(item => item.blocks))?.record;
  const latest = records[0];
  const state: ExtensionState = existingLead || active ? "active_request" :
    quota.limit === null ? "missing_limit" : quota.remaining === 0 ? "limit_reached" :
    latest ? "resend_available" : "new";
  return { actor, databases, today, account, targetUrl, records, latest, state, quota, existingLead };
}

type Inspection = Awaited<ReturnType<typeof inspect>>;
function result(value: Inspection, includeHistory = false): ExtensionCheck {
  const { actor, today, account, targetUrl, records, latest, state, quota } = value;
  return { today, targetUrl, user: { id: actor.$id, name: actor.name }, account: projectAccount(account), state, ...quota,
    canRecord: state === "new" || state === "resend_available",
    previousRequest: latest ? { status: isWithdrawnLinkedinRequest(latest) ? "withdrawn" : latest.status,
      dateSent: latest.dateSent } : null,
    // Opaque revision proves the user checked the exact account/profile/history before saving.
    revision: createHash("sha256").update(JSON.stringify([actor.$id, account.$id, targetUrl, today,
      records.map(r => [r.$id, r.$updatedAt, r.status, r.dateSent, r.agentId]),
      value.existingLead && [value.existingLead.$id,value.existingLead.$updatedAt,value.existingLead.status]])).digest("hex"),
    history: includeHistory ? records.map(record => projectExtensionHistory(record, actor.$id)) : [] };
}

export async function checkLinkedinExtension(input: { accountId: string; targetUrl: string }, includeHistory = false) {
  return result(await inspect(input), includeHistory);
}

export async function recordLinkedinExtension(input: {
  accountId: string; targetUrl: string; revision?: string; confirmResend: boolean;
  initialInvitationText?: string; expectedUserId?: string;
}): Promise<ExtensionRecord> {
  const current = await inspect(input, true);
  const beta = await hasLinkedinConversationAccess(current.databases, current.actor);
  const initialInvitationText = input.initialInvitationText;
  if (!beta && input.initialInvitationText !== undefined) throw new LinkedinExtensionError(403, 'LinkedIn Conversations access is required.');
  if (beta && (!initialInvitationText?.trim() || initialInvitationText.length > LINKEDIN_INVITATION_TEXT_LIMIT)) {
    throw new LinkedinExtensionError(400, 'Update LinkedIn Helper, refresh accounts, and enter the initial invitation text before recording.');
  }
  if (beta && input.expectedUserId !== current.actor.$id) throw new LinkedinExtensionError(409, 'Refresh accounts before recording this invitation.');
  const checked = result(current);
  if (input.revision && checked.revision !== input.revision) throw new LinkedinExtensionError(409, "The profile history or business date changed. Check again before recording.");
  if (!input.revision && (!checked.canRecord || current.latest)) return { ...checked, mode: "existing" };
  if (!checked.canRecord) throw new LinkedinExtensionError(409, "This request cannot be recorded. Check the profile for its current status.");
  if (current.latest && (!input.confirmResend || !input.revision)) throw new LinkedinExtensionError(409, "Confirm the resend before changing the existing request.");
  let mode: "created" | "resent";
  if (current.latest) {
    // Reuse the existing resend business operation, including its permission and limit checks.
    // Reuse the legacy row; the request action saves its canonical profile URL.
    const saved = await createLinkedinRequestAction({ currentUserId: current.actor.$id,
      accountId: current.account.$id, targetUrl: current.latest.targetUrl, dateSent: current.today,
      ...(initialInvitationText ? { initialInvitationText } : {}) });
    mode = saved.mode;
  } else {
    // Stable company/profile ID makes concurrent extension creates collide at the database.
    const id = `ext_${createHash("sha256").update(JSON.stringify([current.account.company.trim(), current.targetUrl])).digest("hex").slice(0, 32)}`;
    try {
      const conversationId = initialInvitationText ? randomUUID() : undefined;
      if (conversationId && initialInvitationText) await stageLinkedinInvitation(current.databases, conversationId, initialInvitationText);
      await current.databases.createDocument(DATABASE_ID, COLLECTIONS.LINKEDIN_REQUESTS, id, {
        accountId: current.account.$id, agentId: current.actor.$id, teamLeadId: current.actor.teamLeadId || null,
        company: current.account.company.trim(), targetUrl: current.targetUrl,
        dateSent: `${current.today}T00:00:00.000Z`, status: "sent", acceptedAt: null,
        leadId: null, withdrawnAt: null, isActive: true,
        ...(conversationId ? { conversationId } : {}),
      }, [Permission.read(Role.user(current.actor.$id)), Permission.update(Role.user(current.actor.$id)),
        Permission.delete(Role.user(current.actor.$id)), Permission.read(Role.label("admin"))]);
      await logAuditAction(current.databases, { action: "LINKEDIN_REQUEST_CREATE", actorId: current.actor.$id,
        actorName: current.actor.name, targetType: "linkedin_request", targetId: id,
        metadata: { accountId: current.account.$id, company: current.account.company.trim(),
          targetUrl: current.targetUrl, dateSent: `${current.today}T00:00:00.000Z`, source: "extension" } });
    } catch (error) {
      if (error instanceof LinkedinLeadProtectionError) throw new LinkedinExtensionError(409,
        'A lead already exists for this profile. Check its current status before recording.');
      if ((error as { code?: number }).code === 409) throw new LinkedinExtensionError(409, "This profile was recorded while you were checking. Check again; no second request was added.");
      throw error;
    }
    mode = "created";
  }
  // The completed write is authoritative. Avoid repeating every scan just to construct its response.
  const wasCountedToday = getLinkedinRequestDateFilterValue(current.latest?.dateSent ?? '') === current.today &&
    current.latest.accountId === current.account.$id;
  const used = checked.used + (wasCountedToday ? 0 : 1);
  return { ...checked, mode, state: "active_request", canRecord: false, history: [],
    previousRequest: { status: "sent", dateSent: `${current.today}T00:00:00.000Z` },
    used, remaining: checked.limit === null ? null : Math.max(0, checked.limit - used) };
}
