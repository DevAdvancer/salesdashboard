// User types
export type UserRole = 'admin' | 'developer' | 'team_lead' | 'senior_tl' | 'agent' | 'lead_generation' | 'monitor' | 'operations' | 'compliance' | 'resume_admin';

export const VALID_ROLES: UserRole[] = ['admin', 'developer', 'team_lead', 'senior_tl', 'agent', 'lead_generation', 'monitor', 'operations', 'compliance', 'resume_admin'];

export function isValidRole(value: string): value is UserRole {
  return VALID_ROLES.includes(value as UserRole);
}

// Department splits the workforce between the existing Sales team and a
// parallel Resume team. Defaults to 'sales' for legacy user docs that predate
// the field; the schema-sync backfill sets 'sales' on every existing record.
export type Department = 'sales' | 'resume';

export const VALID_DEPARTMENTS: Department[] = ['sales', 'resume'];

export function isValidDepartment(value: string): value is Department {
  return VALID_DEPARTMENTS.includes(value as Department);
}

export interface User {
  /** Server-issued UI attribution during native Appwrite impersonation; never stored. */
  impersonatorUserId?: string;
  impersonatorName?: string;
  $id: string;
  name: string;
  email: string;
  role: UserRole;
  /** @default 'sales' — set explicitly to 'resume' for Resume team members. */
  department: Department;
  teamLeadId: string | null;
  branchIds: string[];
    primaryBranchId?: string | null;
    notificationsEnabled?: boolean;
  notificationEmails?: string;
  isActive?: boolean;
  /** @deprecated Use branchIds instead */
  branchId?: string | null;
  $createdAt?: string;
  $updatedAt?: string;
}

export interface CreateUserInput {
  name: string;
  email: string;
  password: string;
  role: UserRole;
  department?: Department;
  teamLeadId?: string;
  branchIds: string[];
    primaryBranchId?: string | null;
  }

export interface CreateTeamLeadInput {
  name: string;
  email: string;
  password: string;
  department?: Department;
  branchIds: string[];
    primaryBranchId?: string | null;
  }

export interface CreateAgentInput {
  name: string;
  email: string;
  password: string;
  role?: Extract<UserRole, 'agent' | 'lead_generation' | 'monitor' | 'operations' | 'compliance' | 'resume_admin'>;
  department?: Department;
  teamLeadId?: string;
  branchIds: string[];
    primaryBranchId?: string | null;
  }

// Lead types
export interface Lead {
  $id: string;
  data: string; // JSON serialized lead data
  history?: string; // Server-owned recent audit events; full archive is in lead_history.
  status: string;
  ownerId: string;
  assignedToId: string | null;
  branchId: string | null;
  isClosed: boolean;
  closedAt: string | null;
  nextFollowUpAt?: string | null;
  nextAction?: string | null;
  lastContactedAt?: string | null;
  followUpStatus?: 'pending' | 'completed' | 'overdue' | string | null;
  $createdAt?: string;
  $updatedAt?: string;
  $permissions?: string[];
}

// One row per (lead, original TL) LG → TL handoff. Written at the
// moment a lead_generation actor hands a lead to a Team Lead and
// never updated. The "Lead Gen Team Handoffs" dashboard groups these
// rows by `teamLeadId` to compute the per-TL count, which is exact
// by construction because a later reassignment never produces a new
// row. Indexed on `leadId` (unique) so each lead can have at most
// one handoff row.
export interface LgHandoff {
  $id: string;
  leadId: string;
  teamLeadId: string;
  leadGenerationId: string;
  handedOffAt: string;
  branchId?: string | null;
  $createdAt?: string;
  $updatedAt?: string;
}

// Lifecycle of a not_interested_leads row.
export type NotInterestedStatus = 'active' | 'reopened';

// One row per "Not Interested" marking event. A lead can have multiple
// rows across its lifetime — each time an agent marks it not-interested
// a fresh `active` row is written; the prior `active` row is flipped to
// `reopened` in the same transaction. Reports count only `status: 'active'`
// rows in the selected date range, attributed to the agent who previously
// owned the lead (`previousOwnerId`).
export interface NotInterestedLeadEvent {
  $id: string;
  leadId: string;
  markedById: string;
  markedByName: string;
  markedAt: string;
  previousOwnerId: string;
  previousAssignedToId?: string | null;
  branchId?: string | null;
  reason?: string | null;
  status: NotInterestedStatus;
  reopenedAt?: string | null;
  reopenedById?: string | null;
  $createdAt?: string;
  $updatedAt?: string;
}

export type LeadDataValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | string[]
  | number[]
  | Record<string, unknown>
  | unknown[];

export type LeadData = Record<string, LeadDataValue>;

// Branch types
export interface Branch {
  $id: string;
  name: string;
  isActive: boolean;
  $createdAt?: string;
  $updatedAt?: string;
}

export interface CreateBranchInput {
  name: string;
}

export interface UpdateBranchInput {
  name?: string;
  isActive?: boolean;
}

// Lead validation types
export interface LeadValidationResult {
  isValid: boolean;
  /** Preview only. The create action revalidates before reusing the existing row. */
  canReuse?: boolean;
  existingLeadStatus?: string;
  duplicateField?: 'email' | 'phone' | 'linkedinProfileUrl';
  existingLeadId?: string;
  existingBranchId?: string;
}

export interface CreateLeadInput {
  data: LeadData;
  assignedToId?: string;
  status: string;
  branchId?: string | null;
}

export type LeadRequestStatus = 'pending' | 'moved' | 'rejected';

// ─── Call Requests (Sales → Resume) ─────────────────────────────────────────
// A Sales agent/team_lead raises a call request against one of their clients.
// The Resume team lead sees it on the Calls page and either handles it or
// assigns it to a Resume user. Status walks not_called → pending_documents →
// call_done. The per-request chat is stored as a JSON array on the document —
// each message is tagged with the sender's team so the same thread renders
// "Sales" and "Resume" sides. System lines (status changes) use team 'system'.
export type CallRequestStatus = 'not_called' | 'pending_documents' | 'call_done' | 'moved_to_marketing';

export const CALL_REQUEST_STATUSES: CallRequestStatus[] = [
  'not_called',
  'pending_documents',
  'call_done',
  'moved_to_marketing',
];

export function isValidCallRequestStatus(value: string): value is CallRequestStatus {
  return CALL_REQUEST_STATUSES.includes(value as CallRequestStatus);
}

export type CallRequestChatTeam = 'sales' | 'resume' | 'system';

export interface CallRequestChatMessage {
  id: string;
  team: CallRequestChatTeam;
  contactPhone?: string;
  senderId: string;
  senderName: string;
  body: string;
  createdAt: string;
}

// One snapshot entry of the document checklist confirmed at submit time.
export interface CallRequestChecklistItem {
  key: string;
  label: string;
  confirmed: boolean;
  notApplicable?: boolean;
}

export interface CallRequest {
  $id: string;
  leadId: string;
  clientName: string;
  status: CallRequestStatus;
  requestedById: string;
  requestedByName: string;
  assignedToId?: string | null;
  assignedToName?: string | null;
  /** JSON string: CallRequestChecklistItem[] */
  documentsChecklist?: string | null;
  /** JSON string: CallRequestChatMessage[] */
  chat?: string | null;
  createdAt: string;
  updatedAt?: string | null;
  $createdAt?: string;
  $updatedAt?: string;
  resumeProfileId?: string | null;
  canOpenProfile?: boolean;
}

export const RESUME_PROFILE_STAGES = [
  'Tenure making',
  'Approval',
  'Formatting',
  'Sent',
  'Modification/Approval',
  'Stalled',
] as const;

export type ResumeProfileStage = typeof RESUME_PROFILE_STAGES[number];

export type ResumeProfileDataValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | string[]
  | number[]
  | Record<string, unknown>
  | unknown[];

export type ResumeProfileData = Record<string, ResumeProfileDataValue>;

export interface ResumeProfile {
  $id: string;
  callRequestId?: string | null;
  leadId?: string | null;
  candidateName: string;
  technology?: string | null;
  usaArrival?: string | null;
  bachelors?: string | null;
  masters?: string | null;
  cpt?: string | null;
  cptDetails?: string | null;
  opt?: string | null;
  optDetails?: string | null;
  stemOpt?: string | null;
  stemOptDetails?: string | null;
  experience?: string | null;
  data?: string | null;
  missingDocs?: string | null;
  resumeTimeline?: string | null;
  remarks?: string | null;
  stage: ResumeProfileStage | string;
  assignedToId?: string | null;
  assignedToName?: string | null;
  createdBy?: string | null;
  createdByName?: string | null;
  createdAt: string;
  updatedAt?: string | null;
  stageUpdatedAt?: string | null;
  lastAlertStage?: string | null;
  lastAlertAt?: string | null;
  /** True once promoted to the Marketing page (analogous to a lead's isClosed). */
  movedToMarketing?: boolean | null;
  marketingMovedAt?: string | null;
  complianceStatus?: 'pending' | 'approved' | 'rejected' | string | null;
  complianceApprovedAt?: string | null;
  complianceApprovedById?: string | null;
  complianceNotes?: string | null;
  $createdAt?: string;
  $updatedAt?: string;
}

export interface LeadRequest {
  $id: string;
  name: string;
  email: string;
  phone: string;
  linkedinProfileUrl: string;
  city: string;
  interestedService: string;
  referrerName: string;
  notes: string;
  referrerCompany?: string;
  bonusAmount?: string;
  paymentDate?: string;
  paymentMode?: string;
  salesPerson?: string;
  data: string;
  status: LeadRequestStatus | string;
  duplicateMessage?: string | null;
  movedLeadId?: string | null;
  movedById?: string | null;
  movedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  $createdAt?: string;
  $updatedAt?: string;
}

export interface LeadListFilters {
  ids?: string[];
  status?: string;
  assignedToId?: string;
  ownerId?: string;
  branchId?: string;
  teamLeadId?: string;
  dateFrom?: string;
  dateTo?: string;
  closedAtFrom?: string;
  closedAtTo?: string;
  searchQuery?: string;
  isClosed?: boolean;
  includeClosed?: boolean;
  limit?: number;
  /** When true, restrict to leads owned by OR assigned to the requesting user. */
  mine?: boolean;
  excludeClientStatuses?: boolean;
  /** Primary descending order; Client History uses the actual closure time. */
  sortBy?: 'closedAt' | 'updatedAt';
}

// Form configuration types
export type FieldType = 'text' | 'email' | 'phone' | 'dropdown' | 'textarea' | 'checklist';

export interface FormField {
  id: string;
  type: FieldType;
  label: string;
  key: string;
  required: boolean;
  visible: boolean;
  order: number;
  options?: string[];
  placeholder?: string;
  validation?: {
    pattern?: string;
    minLength?: number;
    maxLength?: number;
  };
}

export interface FormConfig {
  $id: string;
  fields: string; // JSON serialized FormField[]
  version: number;
  updatedBy: string;
  $createdAt?: string;
  $updatedAt?: string;
}

// Access configuration types
export type ComponentKey =
  | 'client-progress'
  | 'client-progress-report'
  | 'dashboard'
  | 'chat'
  | 'leads'
  | 'history'
  | 'user-management'
  | 'field-management'
  | 'settings'
  | 'beta'
  | 'branch-management'
  | 'mock'
  | 'assessment-support'
  | 'interview-support'
  | 'hierarchy'
  | 'work-queue'
  | 'reports'
  | 'notifications'
  | 'attendance'
  | 'attendance-report'
  | 'lead-requests'
  | 'linkedin-requests'
  | 'linkedin-conversations'
  | 'linkedin-account-management'
  | 'linkedin-reports'
  | 'payments-report'
  | 'target-report'
  | 'resume-dashboard'
  | 'resume-profiles'
  | 'resume-marketing'
  | 'resume-chat'
  | 'resume-hierarchy'
  | 'technical-payments'
  | 'followups-payments'
  | 'request-calls'
  | 'call-requests'
  | 'assigned-report'
  | 'team-report'
  | 'compliance-dashboard'
  | 'resume-reports'
  | 'resume-data-books'
  | 'resume-request-calls'
  | 'my-call-requests';

export interface AccessRule {
  $id?: string;
  componentKey: ComponentKey;
  role: UserRole;
  allowed: boolean;
}

export interface AccessConfig {
  rules: AccessRule[];
  canAccess: (componentKey: ComponentKey, role: UserRole) => boolean;
}

export type LinkedinAccountType = 'main' | 'sudo';

export interface LinkedinAccount {
  $id: string;
  assignedUserId: string;
  teamLeadId: string | null;
  company: string;
  idName: string;
  accountType: LinkedinAccountType;
  mainAccountId: string | null;
  isActive: boolean;
  licenseType?: string;
  connectionLimit?: number;
  createdBy?: string;
  updatedBy?: string;
  $createdAt?: string;
  $updatedAt?: string;
}

export type LinkedinRequestStatus = 'sent' | 'accepted' | 'withdrawn';

export interface LinkedinRequest {
  $id: string;
  accountId: string;
  agentId: string;
  teamLeadId: string | null;
  company: string;
  targetUrl: string;
  coldCall?: boolean;
  coldCallPhone?: string | null;
  recordSource?: 'lead_backfill' | null;
  dateSent: string;
  status: LinkedinRequestStatus;
  acceptedAt: string | null;
  conversationId?: string | null;
  leadId?: string | null;
  withdrawnAt?: string | null;
  isActive?: boolean;
  $createdAt?: string;
  $updatedAt?: string;
}

export interface AttendanceRecord {
  $id: string;
  dateKey: string;
  userId: string;
  teamLeadId: string | null;
  present: boolean;
  presentAt: string | null;
  outlookConnected: boolean;
  lastSeenAt: string | null;
  lastSeenPath: string | null;
  absentNotifiedAt: string | null;
  adminEscalatedAt: string | null;
  delegateUserId: string | null;
  assignedById: string | null;
  assignedAt: string | null;
  presentWithDelegateFlag?: boolean;
  $createdAt?: string;
  $updatedAt?: string;
}

export type ChatChannelType = 'announcement' | 'general';

export interface ChatMessage {
  $id: string;
  channel: ChatChannelType;
  /**
   * Department the message belongs to. Each team (Sales / Resume) has its
   * own pair of channels (announcement / general) — messages are never
   * shared across departments. Leadership roles (admin/developer/monitor/
   * operations) can read and post in either department by switching the
   * sidebar view; the department on the message is what was active at
   * post time.
   */
  department: Department;
  body: string;
  createdById: string;
  createdByName: string;
  createdAt: string;
  $createdAt?: string;
  $updatedAt?: string;
}

// Audit Log types
export type AuditLogAction =
  | 'CALL_REQUEST_CREATE'
  | 'CALL_REQUEST_ASSIGN'
  | 'CALL_REQUEST_STATUS'
  | 'CALL_REQUEST_MESSAGE'
  | 'resume_profile.created'
  | 'resume_profile.updated'
  | 'resume_profile.deleted'
  | 'resume_profile.moved_to_marketing'
  | 'USER_CREATE'
  | 'USER_UPDATE'
  | 'USER_DELETE'
  | 'LEAD_CREATE'
  | 'LEAD_UPDATE'
  | 'LEAD_DELETE'
  | 'FORM_CONFIG_UPDATE'
  | 'SETTINGS_UPDATE'
  | 'BRANCH_CREATE'
  | 'BRANCH_UPDATE'
  | 'LOGIN'
  | 'LOGOUT'
  | 'MOCK_EMAIL_SENT'
  | 'INTERVIEW_EMAIL_SENT'
  | 'ASSESSMENT_EMAIL_SENT';

export interface AuditLog {
  $id: string;
  action: string;
  actorId: string;
  actorName: string;
  targetId?: string;
  targetType: string;
  metadata?: string; // JSON string
  createdAt: string;
}

// Authentication context types
export interface AuthContext {
  user: User | null;
  isAdmin: boolean;
  isDeveloper: boolean;
  isTeamLead: boolean;
  isSeniorTL: boolean;
  isAgent: boolean;
  isLeadGeneration: boolean;
  isMonitor: boolean;
  isOperations: boolean;
  isResumeTeam: boolean;
  isSalesTeam: boolean;
  canManageAttendance: boolean;
  /**
   * The dashboard the user is currently viewing. For leadership roles
   * (admin/developer/monitor/operations) this can differ from
   * `user.department` because they can switch dashboards from the sidebar.
   * For all other users it always matches `user.department`.
   */
  activeDashboard: Department;
  /**
   * True when the current role is allowed to switch dashboards in-app.
   * Only leadership roles (admin/developer/monitor/operations) get this.
   */
  canSwitchDashboard: boolean;
  /**
   * Switch the active dashboard. Only takes effect when `canSwitchDashboard`
   * is true; otherwise it is a no-op.
   */
  setActiveDashboard: (next: Department) => void;
  loading: boolean;
  /**
   * True once `syncServerSession` has finished its first attempt for the
   * current session. Pages that call server actions on mount should wait
   * for this flag so the crm_appwrite_jwt cookie is in place before the
   * first request — otherwise createSessionClient falls through to the
   * legacy a_session_* cookie loop and may 500 with "No session".
   */
  serverSessionReady: boolean;
  /** Rotate an expired CRM JWT using the existing native Appwrite session. */
  recoverServerSession: (checkStartedAt?: number) => Promise<void>;
  sessionRestoreError?: string;
  retrySessionRestore?: () => void;
  /** Native password session exists, but its second factor is not complete. */
  nativeMfaPending?: boolean;
  /** Fresh server bootstrap; never restored from browser storage. */
  initialAccess?: { userId: string; status: import('@/lib/server/crm-access').CrmAccessStatus } | null;
  login: (email: string, password: string) => Promise<User | null>;
  logout: () => Promise<void>;
}

// History types
export interface HistoryFilters {
  dateFrom?: string;
  dateTo?: string;
  branchId?: string;
  agentId?: string;
  status?: string;
  closedBy?: string;
}

export interface HistoryEntry extends Lead {
  isClosed: true;
  closedAt: string;
}

export type PaymentStatus = 'not_paid' | 'partially_paid' | 'fully_paid' | 'non_upfront' | 'refunded';

export interface ClientPaymentPlan {
  paymentType?: 'upfront' | 'non_upfront' | 'registration';
  percent: number;
  months: number;
  upfrontAmount: number;
  cycleId?: string;
  closure?: {
    closedAt: string;
    ownerId: string;
    assignedToId: string | null;
    branchId: string | null;
    branchSource?: 'selected' | 'primary';
    leadAmount: number;
  };
}

export interface ClientPaymentUpdate {
  id: string;
  sourceFollowupId?: string;
  creditedAgentId?: string;
  creditedAgentName?: string;
  status: PaymentStatus;
  note?: string | null;
  actorId: string;
  actorName: string;
  createdAt: string;
  /** Business date of the payment; createdAt remains the audit timestamp. */
  paymentDate?: string;
  /** Read-time interpretation of a legacy followup edit, not a new receipt. */
  followupEdit?: boolean;
  /** Original stored snapshot amount, retained when deriving an adjustment. */
  recordedAmount?: number;
  /** Amount paid on this specific update, if any. Stored in the
   * `updates` JSON string; older records have no amount. */
  amount?: number | null;
}

export interface ClientPaymentRecord {
  $id: string;
  leadId: string;
  personalDetails: Record<string, unknown>;
  paymentPlan: ClientPaymentPlan;
  status: PaymentStatus;
  updates: ClientPaymentUpdate[];
  previousRecords?: ClientPaymentRecord[];
  /** Display-only follow-ups read from their source; never included in payment totals. */
  followupUpdates?: ClientPaymentFollowupUpdate[];
  lifecycleEvents?: import('@/lib/utils/lead-payment-cycle').LeadLifecycleEvent[];
  createdAt: string;
  updatedAt?: string | null;
  lastReminderAt?: string | null;
  updatedById?: string | null;
  updatedByName?: string | null;
}

export interface ClientPaymentFollowupUpdate {
  id: string;
  amount: number;
  status: 'paid' | 'refunded';
  note: string | null;
  actorId: string;
  actorName: string;
  creditedAgentId?: string;
  creditedAgentName?: string;
  /** Original entry timestamp, retained separately from a later edit. */
  recordedAt?: string;
  recordedById?: string;
  systemCreatedAt?: string;
  createdAt: string;
  paymentDate: string;
}

export type LeadNoteVisibility = 'team' | 'leadership' | 'private';

export interface LeadNote {
  $id: string;
  leadId: string;
  authorId: string;
  authorName: string;
  body: string;
  visibility: LeadNoteVisibility;
  createdAt: string;
  updatedAt?: string | null;
}

export type CoachingNoteVisibility = 'private' | 'leadership';

export interface CoachingNote {
  $id: string;
  targetUserId: string;
  targetUserName?: string | null;
  authorId: string;
  authorName: string;
  note: string;
  visibility: CoachingNoteVisibility;
  createdAt: string;
  updatedAt?: string | null;
}

export type ReviewQueueStatus = 'open' | 'approved' | 'rejected' | 'resolved';

export interface ReviewQueueItem {
  $id: string;
  type: string;
  status: ReviewQueueStatus | string;
  targetId: string;
  targetType: string;
  requestedById: string;
  requestedByName: string;
  assignedReviewerId?: string | null;
  reason?: string | null;
  metadata?: string | null;
  createdAt: string;
  resolvedAt?: string | null;
}

export interface NotificationRecord {
  $id: string;
  recipientId: string;
  type: string;
  title: string;
  body: string;
  targetId?: string | null;
  targetType?: string | null;
  readAt?: string | null;
  createdAt: string;
}

// Aggregate counter of how many leads a Team Lead has received from
// lead_generation actors. Document id == TL user id. See
// app/actions/tl-lead-counts.ts.
export interface TlLeadCount {
  $id: string;
  userId: string;
  leadCount: number;
  updatedAt: string;
}

// ─── Monthly Targets ────────────────────────────────────────────────────
// One document per (team_lead_id, month_key). Admins set the total
// amount for a TL's team for the month; TLs then split that total
// across their agents via MonthlyTargetAssignment rows.
export type MonthlyTargetMetric = "amount" | "closures";

export interface MonthlyTarget {
  $id: string;
  teamLeadId: string;
  teamLeadName?: string | null;
  /** YYYY-MM (e.g. "2026-06") */
  monthKey: string;
  /** The goal in dollars or closed leads, according to metric. */
  totalAmount: number;
  metric?: MonthlyTargetMetric;
  /** Active assignment group. Legacy targets use their document ID. */
  assignmentGroupId?: string | null;
  note?: string | null;
  createdById: string;
  createdByName?: string | null;
  createdAt: string;
  updatedAt?: string | null;
  updatedById?: string | null;
  updatedByName?: string | null;
}

// One document per (monthly_target_id, agent_id). Carries the
// per-agent target amount a TL assigns within their team's monthly
// target. `amount` is summed to derive the TL's split total.
export interface MonthlyTargetAssignment {
  $id: string;
  monthlyTargetId: string;
  teamLeadId: string;
  agentId: string;
  agentName?: string | null;
  amount: number;
  createdAt: string;
  updatedAt?: string | null;
  updatedById?: string | null;
  updatedByName?: string | null;
}

// One document per upfront payment collected when an Assessment or Interview
// support email is sent successfully. Written only after the email succeeds.
export interface TechnicalPayment {
  $id: string;
  leadId: string;
  userId: string;
  amount: number;
  type: 'assessment' | 'interview';
  createdAt: string;
}

// ─── Pending Amounts ─────────────────────────────────────────────────────────
// Tracks the remaining balance on a client payment record, bucketed by
// calendar month (YYYY-MM). When an operator adds a payment update with a
// pending amount the remaining balance is written here; when the balance
// reaches zero the row is marked "cleared".
export type PendingAmountStatus = 'pending' | 'cleared';

export interface PendingAmount {
  $id: string;
  leadId: string;
  paymentRecordId: string;
  /** YYYY-MM, e.g. "2026-07" */
  monthKey: string;
  pendingAmount: number;
  status: PendingAmountStatus;
  createdAt: string;
  updatedAt?: string | null;
  updatedById?: string | null;
  updatedByName?: string | null;
}

export type FollowupsPaymentCompany =
  | 'Silverspace INC'
  | 'Flawless-ED'
  | 'Vizva INC';

export const FOLLOWUPS_PAYMENT_COMPANIES: FollowupsPaymentCompany[] = [
  'Silverspace INC',
  'Flawless-ED',
  'Vizva INC',
];

export type FollowupsPaymentStatus = 'registration' | 'paid' | 'refunded';

export interface PreviousFollowupsPayment {
  $id: string;
  leadId: string;
  category?: import('@/lib/utils/followups-payment-category').FollowupsPaymentCategory;
  company: FollowupsPaymentCompany;
  candidateName: string;
  amount: number;
  date: string; // YYYY-MM-DD
  remark?: string | null;
  status: FollowupsPaymentStatus;
  createdAt: string;
  createdById?: string | null;
  creditedAgentId?: string | null;
  creditedAgentName?: string | null;
  createdByName?: string | null;
  updatedAt?: string | null;
  updatedById?: string | null;
  updatedByName?: string | null;
}

export interface HolidayCalendarEntry {
  $id: string;
  date: string;
  name: string;
  createdAt: string;
  createdByName?: string | null;
}
