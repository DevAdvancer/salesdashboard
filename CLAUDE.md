# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Common Commands

```bash
bun run dev              # Start dev server → http://localhost:5000
bun run build            # Production build
bun run lint             # ESLint check
bun run test             # Jest tests
bun run test:watch       # Watch mode
bun run test:coverage    # With coverage report

# Appwrite schema
bun run setup:appwrite         # Initialize collections + backfill user.department (run once)
bun run setup:appwrite:dry     # Dry-run — report changes without writing
bun run setup:appwrite:targets # Initialize monthly targets
bun run promote-admin          # Promote a user to admin role

# Data migrations (always dry-run first)
bun run migrate:uk:dry                       # UK database migration dry-run
bun run migrate:uk                           # Apply UK database migration
bun run migrate:not-interested               # Migrate not-interested leads (dry-run)
bun run migrate:not-interested:apply         # Apply migration
bun run backfill:not-interested-events:dry   # Dry-run not-interested event backfill
bun run backfill:not-interested-events:apply # Apply backfill
bun run backfill:lg-handoffs:dry             # Dry-run LG handoffs backfill
bun run backfill:lg-handoffs:apply           # Apply backfill
```

## Architecture Overview

This is a **Next.js 16 App Router CRM** with two separate authentication systems:

### Authentication Systems

1. **Appwrite Auth** (`lib/contexts/auth-context.tsx`, `lib/appwrite.ts`) — CRM user sessions
2. **Azure/MSAL Auth** (`lib/msal-config.ts`, `lib/msal-server-config.ts`) — Microsoft Graph/Outlook access

The two auth systems are independent. A user can be logged into the CRM without being connected to Outlook.

### Provider Chain

```
AzureMsalProvider → ErrorBoundary → AuthProvider → AccessControlProvider → AppLayout → Toaster
```

See [app/layout.tsx](app/layout.tsx) for the exact implementation.

### Data Storage Strategy

- **Leads**: Business fields stored in JSON `data` string field, not individual columns. Metadata fields (`ownerId`, `assignedToId`, `branchId`, `status`) are stable columns.
- **Users**: Stored in Appwrite auth + mirrored in `users` collection. Document ID aligns with Appwrite account ID. Users have a `department` field (`'sales'` | `'resume'`); defaults to `'sales'` for legacy records. `branchIds` (array) is current — `branchId` is deprecated.
- **Dynamic config**: `form_config` and `access_config` collections drive runtime behavior.

### Access Control Enforcement

Two layers work together:

1. **UI layer**: Navigation visibility + `ProtectedRoute` component checks via `access-control-context.tsx`
2. **Database layer**: Appwrite document-level permissions

Never rely on UI hiding alone — enforce at both layers.

### Server Patterns

Three patterns coexist for backend operations:

| Pattern | Location | Use For |
|---|---|---|
| Client SDK | `lib/services/*.ts` | Session-aware CRUD, browser-side operations |
| Server Actions | `app/actions/*.ts` | Privileged access, cross-document checks |
| API Routes | `app/api/**/route.ts` | OAuth callbacks, email proxying, cron jobs |

### Important Code Patterns

**Lead data access**: Use `JSON.parse(lead.data)` to read lead fields. Never assume individual Appwrite attributes for lead business data.

**User hierarchy**: Legacy (`managerId`) and new (`managerIds`, `assistantManagerIds`) fields coexist. Read both when checking hierarchy.

**API vs Client**: Server actions use `node-appwrite` (admin client). Client services use browser Appwrite SDK.

**Data fetching**: `@tanstack/react-query` is the standard for server-state. `@tanstack/react-table` handles tabular data. Charts use `recharts`. Forms use `react-hook-form` + `zod`.

## Key Directories

| Directory | Purpose |
|---|---|
| `app/actions/` | Server actions with privileged Appwrite access |
| `app/api/` | Route handlers (OAuth, email proxy, cron) |
| `app/leads/`, `app/users/`, etc. | Page routes |
| `lib/services/` | Client-side business logic (browser SDK) |
| `lib/server/` | Server-only helpers (node-appwrite, email) |
| `lib/contexts/` | React contexts (Auth, AccessControl) |
| `lib/constants/` | Collection IDs, access rules, component-access map |
| `lib/types/` | TypeScript interfaces (`index.ts`) |
| `components/` | Shared React components |
| `scripts/` | One-off setup/migration scripts |

## Collection IDs

Stored in [lib/constants/appwrite.ts](lib/constants/appwrite.ts). Default IDs:

- `users`, `leads`, `branches`, `form_config`, `access_config`
- `audit_logs`, `lead_notes`, `coaching_notes`, `review_queue`
- `notifications`, `attendance`, `chat_messages`
- `mock_attempts`, `assessment_attempts`, `interview_attempts`
- `linkedin_accounts`, `linkedin_requests`, `client_payments`, `lead_requests`

## Cron Jobs

Automated jobs run via API routes under `app/api/cron/`:

- `linkedin-withdrawal-reminders/` — Reminds agents to withdraw stale LinkedIn requests
- `payment-reminders/` — Follows up on pending client payments
- `partial-paid-reminders/` — Follows up on partially paid client payments
- `target-assignment-email/` — 9 AM Eastern: one email per team whose monthly target or split changed the previous day (To: team lead; CC: agents with a target and the Settings report recipients). Saving a target sends no email immediately.

## User Roles

| Role | Scope |
|---|---|
| `admin` | Full access (bypasses all checks) |
| `developer` | Same as admin |
| `team_lead` | Manage agents, see team leads, attendance |
| `agent` | Own leads only, LinkedIn outreach |
| `lead_generation` | Create leads only, no history/reports |
| `monitor` | Admin-level read visibility. **Not read-only**: may close and reopen leads, update leads it owns or is assigned, and mutate client payments. Cannot set monthly targets or followup payments, and has no admin-level lead update. |
| `operations` | Admin-level read visibility, and read-only in practice: blocked from mutating leads, client payments, monthly targets and followup payments. |

`monitor` and `operations` share read scope but differ on writes, so do not treat them as
interchangeable. The authoritative checks are:

| Guard | File | monitor | operations |
|---|---|---|---|
| Close or reopen a lead | `assertLeadReopenAllowed`, [app/actions/lead.ts](app/actions/lead.ts) | allowed | denied |
| Update a lead | `assertLeadUpdateAllowed`, [app/actions/lead.ts](app/actions/lead.ts) | own or assigned only | denied |
| Client payments | `assertCanMutateClientPayments`, [app/actions/client-payments.ts](app/actions/client-payments.ts) | allowed | denied |
| Monthly targets | [app/actions/monthly-targets.ts](app/actions/monthly-targets.ts) | denied | denied |
| Followup payments | `assertCanMutateFollowups`, [app/actions/previous-followups-payments.ts](app/actions/previous-followups-payments.ts) | denied | denied |

The client-payment allowance is a consequence of the lead one: closing a lead upserts the
matching client payment record, so a role that can close leads must be able to write that record.

## Known Patterns to Maintain

- Lead `data` is JSON string — always parse before reading fields
- Duplicate logic exists between `lib/services/lead-service.ts` and `app/actions/lead.ts` — update both when changing lead behavior
- Two auth systems are independent — CRM auth != Outlook auth
- Tests use Jest (configured in `jest.config.js`)
- Dev server runs on **port 5000** (not 3000)
- Component-level access rules live in `lib/constants/component-access.ts` and `lib/constants/default-access.ts` — update both when adding new roles or routes
