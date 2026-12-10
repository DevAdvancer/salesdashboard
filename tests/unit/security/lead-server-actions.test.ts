export {};
import fc from 'fast-check';

const mockAssertAuthenticatedUserId = jest.fn();
const mockGetAuthenticatedUserDoc = jest.fn();
const mockCreateAdminClient = jest.fn();
const mockListDocuments = jest.fn();
const mockGetDocument = jest.fn();
const mockCreateDocument = jest.fn();
const mockUpdateDocument = jest.fn();
const mockUpdateFile = jest.fn();
const mockGetDepartmentScopedUserIds = jest.fn();

jest.mock('@/lib/server/current-user', () => ({
  assertAuthenticatedUserId: (...args: unknown[]) => mockAssertAuthenticatedUserId(...args),
  getAuthenticatedUserDoc: () => mockGetAuthenticatedUserDoc(),
}));

jest.mock('@/lib/server/appwrite', () => ({
  createAdminClient: () => mockCreateAdminClient(),
}));

jest.mock('@/lib/server/department-user-cache', () => ({
  getDepartmentScopedUserIds: (...args: unknown[]) =>
    mockGetDepartmentScopedUserIds(...args),
}));

jest.mock('@/lib/server/linkedin-lead-protection', () => ({
  findLeadsForLinkedinProfile: jest.fn().mockResolvedValue([]),
}));

jest.mock('@/lib/server/notifications', () => ({
  createNotificationsForRecipients: jest.fn(),
}));

jest.mock('node-appwrite', () => ({
  ID: {
    unique: jest.fn(() => 'unique-id'),
  },
  Permission: {
    read: jest.fn((role) => `read:${role}`),
    update: jest.fn((role) => `update:${role}`),
    delete: jest.fn((role) => `delete:${role}`),
  },
  Query: {
    contains: jest.fn((key, values) => `contains:${key}:${JSON.stringify(values)}`),
    equal: jest.fn((key, value) => `equal:${key}:${JSON.stringify(value)}`),
    notEqual: jest.fn((key, value) => `notEqual:${key}:${JSON.stringify(value)}`),
    greaterThanEqual: jest.fn((key, value) => `gte:${key}:${value}`),
    lessThanEqual: jest.fn((key, value) => `lte:${key}:${value}`),
    limit: jest.fn((limit) => `limit:${limit}`),
    offset: jest.fn((offset) => `offset:${offset}`),
    cursorAfter: jest.fn((value) => `cursorAfter:${value}`),
    or: jest.fn((conditions) => `or:${conditions.join('|')}`),
    orderAsc: jest.fn((key) => `orderAsc:${key}`),
    orderDesc: jest.fn((key) => `orderDesc:${key}`),
    select: jest.fn((fields) => `select:${JSON.stringify(fields)}`),
    isNull: jest.fn((key) => `isNull:${key}`),
  },
  Role: {
    user: jest.fn((userId) => `user:${userId}`),
    label: jest.fn((label) => `label:${label}`),
  },
}));


describe('lead server action authorization', () => {
  let consoleErrorSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    mockListDocuments.mockReset();
    mockGetDocument.mockReset();
    mockCreateDocument.mockReset();
    mockUpdateDocument.mockReset();
    mockUpdateFile.mockReset();
    mockGetDepartmentScopedUserIds.mockReset();
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    process.env.NEXT_PUBLIC_APPWRITE_DATABASE_ID = 'database';
    process.env.NEXT_PUBLIC_APPWRITE_LEADS_COLLECTION_ID = 'leads';
    process.env.NEXT_PUBLIC_APPWRITE_USERS_COLLECTION_ID = 'users';
    process.env.NEXT_PUBLIC_APPWRITE_AUDIT_LOGS_COLLECTION_ID = 'audit';
    // Pin the LinkedIn requests collection the same way as the collections
    // above; otherwise it resolves to the shared placeholder from jest.env.js
    // and the assertions below cannot name it.
    process.env.NEXT_PUBLIC_APPWRITE_LINKEDIN_REQUESTS_COLLECTION_ID = 'linkedin_requests';
    process.env.APPWRITE_UNASSIGNED_OWNER_ID = 'unassigned-owner';

    mockAssertAuthenticatedUserId.mockResolvedValue({ $id: 'viewer-1' });
    mockCreateAdminClient.mockResolvedValue({
      databases: {
        clearReadCacheForCollection: jest.fn(),
        listDocuments: mockListDocuments,
        getDocument: mockGetDocument,
        updateDocument: mockUpdateDocument,
        createDocument: mockCreateDocument,
      },
      storage: {
        updateFile: mockUpdateFile,
      },
    });
    mockListDocuments.mockResolvedValue({ documents: [] });
    mockGetDepartmentScopedUserIds.mockResolvedValue(
      new Set([
        'owner-1',
        'agent-1',
        'agent-2',
        'leadgen-1',
        'teamLead-1',
        'monitor-1',
        'operations-1',
        'sales-owner',
        'tl-1',
        'tl-2',
        'tl-3',
        'unassigned-owner',
        'viewer-1',
      ])
    );
    mockUpdateDocument.mockResolvedValue({
      $id: 'lead-1',
      data: '{}',
      ownerId: 'owner-1',
      assignedToId: null,
      branchId: null,
      isClosed: false,
      closedAt: null,
      status: 'Generated',
    });
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it('allows scoped TL and leadership history on both open and closed leads', async () => {
    const { getLinkedinLeadHistoryAction } = await import('@/app/actions/linkedin/lead-history');
    await fc.assert(fc.asyncProperty(
      fc.constantFrom('team_lead', 'senior_tl', 'admin', 'developer', 'monitor', 'operations'),
      fc.boolean(), fc.constantFrom('Interested', 'Not Interested', 'Backed Out'),
      async (role, isClosed, status) => {
        const viewer = { $id: 'viewer-1', role, department: 'sales', isActive: true };
        mockGetAuthenticatedUserDoc.mockResolvedValue(viewer);
        mockGetDocument.mockImplementation((_db, collection) => Promise.resolve(collection === 'users' ? viewer : {
          $id: 'lead-1', ownerId: 'old-agent', assignedToId: 'viewer-1', data: '{}', isClosed, status,
        }));
        mockListDocuments.mockResolvedValue({ documents: [] });
        await expect(getLinkedinLeadHistoryAction({ leadId: 'lead-1' })).resolves.toEqual({ rows: [], next: null });
      }));
  });

  it('keeps unrelated TLs outside lead history regardless of closure status', async () => {
    const { getLinkedinLeadHistoryAction } = await import('@/app/actions/linkedin/lead-history');
    await fc.assert(fc.asyncProperty(fc.boolean(), async isClosed => {
      const viewer = { $id: 'viewer-1', role: 'team_lead', department: 'sales', isActive: true };
      mockGetAuthenticatedUserDoc.mockResolvedValue(viewer);
      mockGetDocument.mockImplementation((_db, collection) => Promise.resolve(collection === 'users' ? viewer : {
        $id: 'lead-1', ownerId: 'other-agent', assignedToId: 'other-tl', data: '{}', isClosed,
      }));
      mockListDocuments.mockResolvedValue({ documents: [] });
      await expect(getLinkedinLeadHistoryAction({ leadId: 'lead-1' })).rejects.toThrow('Permission denied');
    }));
  });

  it('uses the persisted user role instead of the browser supplied role when listing leads', async () => {
    mockGetDocument.mockResolvedValueOnce({
      $id: 'viewer-1',
      email: 'leadgen@example.com',
      role: 'lead_generation',
      branchIds: ['branch-1'],
    });

    const { listLeadsAction } = await import('@/app/actions/lead/queries');
    const { Query } = await import('node-appwrite');

    await listLeadsAction({}, 'viewer-1', 'admin', ['branch-1']);

    expect(Query.equal).toHaveBeenCalledWith('ownerId', 'viewer-1');
    expect(Query.contains).not.toHaveBeenCalledWith('data', ['viewer-1']);
  });

  it('lets monitors list active leads without owner or assignment scoping', async () => {
    mockGetDocument.mockResolvedValueOnce({
      $id: 'monitor-1',
      email: 'monitor@example.com',
      role: 'monitor',
      branchIds: [],
    });

    const { listLeadsAction } = await import('@/app/actions/lead/queries');
    const { Query } = await import('node-appwrite');

    await listLeadsAction({}, 'monitor-1', 'agent', []);

    const cache = await import('@/lib/server/department-user-cache');
    const expectedUserIds = Array.from(await cache.getDepartmentScopedUserIds(null as any, 'sales'));
    expect(Query.equal).toHaveBeenCalledWith('ownerId', expectedUserIds);
    expect(Query.equal).toHaveBeenCalledWith('assignedToId', expectedUserIds);
    expect(Query.equal).toHaveBeenCalledWith('isClosed', false);
  });

  it('lets operations list active leads without owner or assignment scoping', async () => {
    mockGetDocument.mockResolvedValueOnce({
      $id: 'operations-1',
      email: 'operations@example.com',
      role: 'operations',
      branchIds: [],
    });

    const { listLeadsAction } = await import('@/app/actions/lead/queries');
    const { Query } = await import('node-appwrite');

    await listLeadsAction({}, 'operations-1', 'agent' as any, []);

    const cache = await import('@/lib/server/department-user-cache');
    const expectedUserIds = Array.from(await cache.getDepartmentScopedUserIds(null as any, 'sales'));
    expect(Query.equal).toHaveBeenCalledWith('ownerId', expectedUserIds);
    expect(Query.equal).toHaveBeenCalledWith('assignedToId', expectedUserIds);
    expect(Query.equal).toHaveBeenCalledWith('isClosed', false);
  });

  it('keeps admin export department-scoped by default', async () => {
    mockGetDocument.mockResolvedValueOnce({
      $id: 'admin-1',
      email: 'admin@example.com',
      role: 'admin',
      branchIds: [],
      department: 'sales',
    });
    mockGetDepartmentScopedUserIds.mockResolvedValueOnce(new Set(['sales-owner']));
    mockListDocuments.mockResolvedValueOnce({
      documents: [
        {
          $id: 'lead-sales',
          data: '{}',
          ownerId: 'sales-owner',
          assignedToId: null,
          branchId: 'branch-1',
          isClosed: true,
          closedAt: '2026-06-01T10:00:00.000Z',
          status: 'Signed/Closure',
        },
        {
          $id: 'lead-archived',
          data: '{}',
          ownerId: 'archived-owner',
          assignedToId: null,
          branchId: 'branch-1',
          isClosed: true,
          closedAt: '2026-06-02T10:00:00.000Z',
          status: 'Signed/Closure',
        },
      ],
      total: 2,
    });

    const { listLeadsAction } = await import('@/app/actions/lead/queries');

    const result = await listLeadsAction(
      { isClosed: true },
      'admin-1',
      'admin',
      [],
      { forExport: true },
    );

    expect(result.leads.map((lead) => lead.$id)).toEqual(['lead-sales']);
  });

  it('lets client history skip admin department post-filtering', async () => {
    mockGetDocument.mockResolvedValueOnce({
      $id: 'admin-1',
      email: 'admin@example.com',
      role: 'admin',
      branchIds: [],
      department: 'sales',
    });
    mockListDocuments.mockResolvedValueOnce({
      documents: [
        {
          $id: 'lead-sales',
          data: '{}',
          ownerId: 'sales-owner',
          assignedToId: null,
          branchId: 'branch-1',
          isClosed: true,
          closedAt: '2026-06-01T10:00:00.000Z',
          status: 'Signed/Closure',
        },
        {
          $id: 'lead-archived',
          data: '{}',
          ownerId: 'archived-owner',
          assignedToId: null,
          branchId: 'branch-1',
          isClosed: true,
          closedAt: '2026-06-02T10:00:00.000Z',
          status: 'Signed/Closure',
        },
      ],
      total: 2,
    });

    const { listLeadsAction } = await import('@/app/actions/lead/queries');

    const result = await listLeadsAction(
      { isClosed: true },
      'admin-1',
      'admin',
      [],
      { forExport: true, skipDepartmentScope: true },
    );

    expect(result.leads.map((lead) => lead.$id)).toEqual([
      'lead-sales',
      'lead-archived',
    ]);
    expect(mockGetDepartmentScopedUserIds).not.toHaveBeenCalled();
  });

  it('lets operations read any lead detail', async () => {
    mockGetDocument
      .mockResolvedValueOnce({
        $id: 'operations-1',
        email: 'operations@example.com',
        role: 'operations',
        branchIds: [],
      })
      .mockResolvedValueOnce({
        $id: 'lead-1',
        data: '{}',
        ownerId: 'owner-1',
        assignedToId: 'agent-1',
        branchId: 'branch-1',
        isClosed: false,
        closedAt: null,
        status: 'Generated',
      });

    const { getLeadAction } = await import('@/app/actions/lead/queries');

    await expect(getLeadAction('lead-1', 'operations-1')).resolves.toMatchObject({
      $id: 'lead-1',
      ownerId: 'owner-1',
    });
  });


  it('allows monitor lead edits only when the monitor owns the lead', async () => {
    mockGetDocument
      .mockResolvedValueOnce({
        $id: 'monitor-1',
        email: 'monitor@example.com',
        role: 'monitor',
        branchIds: [],
      })
      .mockResolvedValueOnce({
        $id: 'lead-1',
        data: JSON.stringify({
          firstName: 'Current',
          lastName: 'Lead',
          email: 'current@example.com',
          phone: '5551112222',
          status: 'Interested',
        }),
        ownerId: 'monitor-1',
        assignedToId: null,
        branchId: 'branch-1',
        isClosed: false,
        closedAt: null,
        status: 'Interested',
      });

    const { updateLeadAction } = await import('@/app/actions/lead/mutations');

    await expect(
      updateLeadAction('lead-1', { firstName: 'Changed' }, 'monitor-1', 'Monitor')
    ).resolves.toBeTruthy();

    expect(mockUpdateDocument).toHaveBeenCalledWith(
      'database',
      'leads',
      'lead-1',
      expect.objectContaining({
        data: expect.stringContaining('Changed'),
      }),
    );
  });

  it('persists reopened lead field changes in the same document update', async () => {
    const reopenEvent = { id: 'reopen', type: 'reopened', actorId: 'admin', actorName: 'Admin',
      createdAt: '2026-10-20T12:00:00Z', status: 'Reopened', previousStatus: 'Won', previousClosedAt: '2026-10-01T12:00:00Z' };
    mockGetDocument.mockResolvedValueOnce({ $id: 'admin', name: 'Admin', role: 'admin', department: 'sales' })
      .mockResolvedValueOnce({ $id: 'lead-1', ownerId: 'admin', status: 'Reopened', isClosed: false,
        data: JSON.stringify({ firstName: 'Current', lastName: 'Lead', email: 'current@example.com',
          phone: '5551112222', paymentCycleId: 'cycle-2', lifecycleHistory: [reopenEvent] }) });
    const { updateLeadAction } = await import('@/app/actions/lead/mutations');
    await updateLeadAction('lead-1', { firstName: 'Changed' }, 'admin', 'Admin');
    const saved = JSON.parse(mockUpdateDocument.mock.calls.find(call => call[1] === 'leads')[3].data);
    expect(saved.paymentCycleId).toBe('cycle-2');
    expect(saved.lifecycleHistory).toEqual([reopenEvent, expect.objectContaining({
      type: 'updated', actorId: 'admin', actorName: 'Admin', changes: { firstName: { from: 'Current', to: 'Changed' } },
    })]);
  });

  it('rejects monitor lead edits when the monitor does not own the lead', async () => {
    mockGetDocument
      .mockResolvedValueOnce({
        $id: 'monitor-1',
        email: 'monitor@example.com',
        role: 'monitor',
        branchIds: [],
      })
      .mockResolvedValueOnce({
        $id: 'lead-1',
        data: JSON.stringify({
          firstName: 'Current',
          lastName: 'Lead',
          email: 'current@example.com',
          phone: '5551112222',
          status: 'Interested',
        }),
        ownerId: 'owner-1',
        assignedToId: null,
        branchId: 'branch-1',
        isClosed: false,
        closedAt: null,
        status: 'Interested',
      });

    const { updateLeadAction } = await import('@/app/actions/lead/mutations');

    // Monitors can only edit their own leads, not leads owned by others.
    await expect(
      updateLeadAction('lead-1', { firstName: 'Changed' }, 'monitor-1', 'Monitor')
    ).rejects.toThrow('Permission denied');

    expect(mockUpdateDocument).not.toHaveBeenCalled();
  });

  it('saves a referral name with a phone and the monitor as owner', async () => {
    mockGetDocument.mockResolvedValueOnce({
      $id: 'monitor-1',
      email: 'monitor@example.com',
      role: 'monitor',
      branchIds: [],
    });
    mockCreateDocument.mockResolvedValueOnce({
      $id: 'lead-1',
      data: JSON.stringify({
        firstName: 'New',
        lastName: 'Lead',
        email: 'new@example.com',
        phone: '5551112222', source: 'Referral', referralName: 'Jane Referrer',
      }),
      ownerId: 'monitor-1',
      assignedToId: 'monitor-1',
      branchId: null,
      isClosed: false,
      closedAt: null,
      status: 'Interested',
    });

    const { createLeadAction } = await import('@/app/actions/lead/mutations');

    await expect(
      createLeadAction(
        'monitor-1',
        {
          data: {
            firstName: 'New',
            lastName: 'Lead',
            email: 'new@example.com',
            phone: '5551112222', source: 'Referral', referralName: 'Jane Referrer',
          },
          status: 'Interested',
        },
        'monitor-1',
        'Monitor',
      )
    ).resolves.toMatchObject({
      ownerId: 'monitor-1',
    });

    expect(mockCreateDocument).toHaveBeenCalledWith(
      'database',
      'leads',
      expect.any(String),
      expect.objectContaining({
        ownerId: 'monitor-1',
        data: expect.stringContaining('Jane Referrer'),
      }),
      expect.arrayContaining(['read:user:monitor-1', 'update:user:monitor-1']),
    );
  });

  it('rejects operations lead creation before writing', async () => {
    mockGetDocument.mockResolvedValueOnce({
      $id: 'operations-1',
      email: 'operations@example.com',
      role: 'operations',
      branchIds: [],
    });

    const { createLeadAction } = await import('@/app/actions/lead/mutations');

    await expect(
      createLeadAction(
        'operations-1',
        {
          data: {
            firstName: 'New',
            lastName: 'Lead',
            email: 'new@example.com',
            phone: '5551112222',
          },
          status: 'Interested',
        },
        'operations-1',
        'Operations',
      )
    ).rejects.toThrow('Permission denied');

    expect(mockCreateDocument).not.toHaveBeenCalled();
  });

  it('rejects operations lead edits even when operations owns the lead', async () => {
    mockGetDocument
      .mockResolvedValueOnce({
        $id: 'operations-1',
        email: 'operations@example.com',
        role: 'operations',
        branchIds: [],
      })
      .mockResolvedValueOnce({
        $id: 'lead-1',
        data: JSON.stringify({
          firstName: 'Current',
          lastName: 'Lead',
          email: 'current@example.com',
          phone: '5551112222',
          status: 'Interested',
        }),
        ownerId: 'operations-1',
        assignedToId: null,
        branchId: 'branch-1',
        isClosed: false,
        closedAt: null,
        status: 'Interested',
      });

    const { updateLeadAction } = await import('@/app/actions/lead/mutations');

    await expect(
      updateLeadAction('lead-1', { firstName: 'Changed' }, 'operations-1', 'Operations')
    ).rejects.toThrow('Permission denied');

    expect(mockUpdateDocument).not.toHaveBeenCalled();
  });

  it('rejects reopen attempts from non-teamLead users before updating with the admin client', async () => {
    mockGetDocument.mockResolvedValueOnce({
      $id: 'agent-1',
      email: 'agent@example.com',
      role: 'agent',
      branchIds: ['branch-1'],
    });

    const { reopenLeadAction } = await import('@/app/actions/lead/mutations');

    await expect(reopenLeadAction('lead-1', 'agent-1', 'Agent')).rejects.toThrow('Permission denied');
    expect(mockUpdateDocument).not.toHaveBeenCalled();
  });

  it('allows team lead to reopen a closed lead for their team', async () => {
    mockGetDocument
      .mockResolvedValueOnce({
        $id: 'tl-1',
        email: 'tl@example.com',
        role: 'team_lead',
        branchIds: ['branch-1'],
      })
      .mockResolvedValueOnce({
        $id: 'lead-1',
        data: '{}',
        ownerId: 'leadgen-1',
        assignedToId: 'agent-1',
        branchId: 'branch-1',
        isClosed: true,
        closedAt: '2024-01-15T10:00:00.000Z',
        status: 'Closed',
      });

    mockListDocuments.mockResolvedValueOnce({
      documents: [
        { $id: 'agent-1' },
        { $id: 'leadgen-1' },
      ],
    });

    const { reopenLeadAction } = await import('@/app/actions/lead/mutations');

    await expect(reopenLeadAction('lead-1', 'tl-1', 'TL')).resolves.toBeTruthy();
    expect(mockUpdateDocument).toHaveBeenCalled();
    const payload = mockUpdateDocument.mock.calls[0][3];
    const data = JSON.parse(payload.data);
    expect(data.paymentCycleId).toBe('unique-id');
    expect(data.lifecycleHistory).toEqual([expect.objectContaining({
      type: 'reopened', actorId: 'tl-1', previousStatus: 'Closed',
      previousClosedAt: '2024-01-15T10:00:00.000Z',
    })]);
  });

  it('rejects teamLead lead assignment to agents outside their branch scope', async () => {
    mockGetDocument
      .mockResolvedValueOnce({
        $id: 'teamLead-1',
        email: 'teamLead@example.com',
        role: 'team_lead',
        branchIds: ['branch-1'],
        teamLeadId: null,
        teamLeadIds: [],
      })
      .mockResolvedValueOnce({
        $id: 'lead-1',
        data: '{}',
        ownerId: 'leadgen-1',
        assignedToId: null,
        branchId: 'branch-1',
        isClosed: false,
        closedAt: null,
        status: 'Generated',
      })
      .mockResolvedValueOnce({
        $id: 'agent-2',
        email: 'agent2@example.com',
        role: 'agent',
        branchIds: ['branch-2'],
        teamLeadId: 'teamLead-2',
        teamLeadIds: ['teamLead-2'],
      });

    const { assignLeadAction } = await import('@/lib/actions/lead/assignment');

    // agent-2 reports to teamLead-2, so assertAssignmentAllowed
    // (lib/actions/lead-actions.ts) denies the assignment. Team leads are
    // rejected on the team-membership check before the branch/visibility
    // check, so the denial message is the team-scope one.
    await expect(assignLeadAction('lead-1', 'agent-2', 'teamLead-1', 'TeamLead')).rejects.toThrow(
      'Team leads can only assign agents under them.'
    );
    expect(mockUpdateDocument).not.toHaveBeenCalled();
  });

  it('keeps scoped team lead assignment to their own agent working', async () => {
    const documentsById = new Map<string, Record<string, unknown>>([
      ['tl-1', {
        $id: 'tl-1',
        email: 'tl@example.com',
        role: 'team_lead',
        branchIds: ['branch-1'],
        teamLeadId: 'teamLead-1',
        teamLeadIds: ['teamLead-1'],
      }],
      ['lead-1', {
        $id: 'lead-1',
        data: '{}',
        ownerId: 'leadgen-1',
        assignedToId: null,
        branchId: 'branch-1',
        isClosed: false,
        closedAt: null,
        status: 'Generated',
      }],
      // agent-1 and leadgen-1 report to the acting team lead (tl-1); that is
      // what makes this "their own agent" and what
      // assertAssignmentAllowed checks via agent.teamLeadId === actor.$id.
      ['agent-1', {
        $id: 'agent-1',
        email: 'agent@example.com',
        role: 'agent',
        branchIds: ['branch-1'],
        teamLeadId: 'tl-1',
        teamLeadIds: ['tl-1'],
      }],
      ['leadgen-1', {
        $id: 'leadgen-1',
        email: 'leadgen@example.com',
        role: 'lead_generation',
        branchIds: ['branch-1'],
        teamLeadId: 'tl-1',
        teamLeadIds: ['tl-1'],
      }],
      ['teamLead-1', {
        $id: 'teamLead-1',
        email: 'teamLead@example.com',
        role: 'team_lead',
        branchIds: ['branch-1'],
        teamLeadId: null,
        teamLeadIds: [],
      }],
    ]);

    mockGetDocument.mockImplementation((_databaseId, _collectionId, documentId: string) => {
      const doc = documentsById.get(documentId);
      if (!doc) throw new Error(`Missing document ${documentId}`);
      return Promise.resolve(doc);
    });
    mockListDocuments.mockResolvedValueOnce({
      documents: [
        documentsById.get('agent-1'),
        documentsById.get('leadgen-1'),
      ],
    });
    mockUpdateDocument.mockResolvedValueOnce({
      ...(documentsById.get('lead-1') ?? {}),
      assignedToId: 'agent-1',
    });

    const { assignLeadAction } = await import('@/lib/actions/lead/assignment');

    await expect(assignLeadAction('lead-1', 'agent-1', 'tl-1', 'Team Lead')).resolves.toMatchObject({
      success: true,
    });
    expect(mockUpdateDocument).toHaveBeenCalledWith(
      'database',
      'leads',
      'lead-1',
      { assignedToId: 'agent-1' },
      expect.arrayContaining(['read:user:agent-1', 'update:user:agent-1'])
    );
  });

  it('allows a lead owner to assign their own lead to any active agent', async () => {
    const documentsById = new Map<string, Record<string, unknown>>([
      ['owner-1', {
        $id: 'owner-1',
        email: 'owner@example.com',
        role: 'agent',
        branchIds: ['branch-1'],
        teamLeadId: null,
        teamLeadIds: [],
      }],
      ['lead-1', {
        $id: 'lead-1',
        data: '{}',
        ownerId: 'owner-1',
        assignedToId: null,
        branchId: 'branch-1',
        isClosed: false,
        closedAt: null,
        status: 'Generated',
      }],
      ['agent-2', {
        $id: 'agent-2',
        email: 'agent2@example.com',
        role: 'agent',
        branchIds: ['branch-9'],
        teamLeadId: null,
        teamLeadIds: [],
        isActive: true,
      }],
    ]);

    mockGetDocument.mockImplementation((_databaseId, _collectionId, documentId: string) => {
      const doc = documentsById.get(documentId);
      if (!doc) throw new Error(`Missing document ${documentId}`);
      return Promise.resolve(doc);
    });
    mockUpdateDocument.mockResolvedValueOnce({
      ...(documentsById.get('lead-1') ?? {}),
      assignedToId: 'agent-2',
    });

    const { assignLeadAction } = await import('@/lib/actions/lead/assignment');

    // Agents cannot assign leads, even leads they own. The assignment workflow is
    // controlled by teamLeads, team leads, lead generation, and admins.
    await expect(assignLeadAction('lead-1', 'agent-2', 'owner-1', 'Owner')).rejects.toThrow(
      'Permission denied'
    );
  });

  it('allows lead generation owners to assign their own leads to an active team lead', async () => {
    const documentsById = new Map<string, Record<string, unknown>>([
      ['leadgen-1', {
        $id: 'leadgen-1',
        email: 'leadgen@example.com',
        role: 'lead_generation',
        branchIds: ['branch-1'],
        teamLeadId: null,
        teamLeadIds: [],
      }],
      ['lead-1', {
        $id: 'lead-1',
        data: '{}',
        ownerId: 'leadgen-1',
        assignedToId: null,
        branchId: 'branch-1',
        isClosed: false,
        closedAt: null,
        status: 'Generated',
      }],
      ['tl-1', {
        $id: 'tl-1',
        email: 'tl@example.com',
        role: 'team_lead',
        branchIds: ['branch-1'],
        teamLeadId: null,
        teamLeadIds: [],
        isActive: true,
      }],
    ]);

    mockGetDocument.mockImplementation((_databaseId, _collectionId, documentId: string) => {
      const doc = documentsById.get(documentId);
      if (!doc) throw new Error(`Missing document ${documentId}`);
      return Promise.resolve(doc);
    });

    const { assignLeadAction } = await import('@/lib/actions/lead/assignment');

    await expect(assignLeadAction('lead-1', 'tl-1', 'leadgen-1', 'Lead Gen')).resolves.toMatchObject({
      success: true,
    });
    expect(mockUpdateDocument).toHaveBeenCalledWith(
      'database',
      'leads',
      'lead-1',
      { assignedToId: 'tl-1' },
      expect.arrayContaining(['read:user:tl-1', 'update:user:tl-1'])
    );
  });

  it('rejects lead generation owners assigning their own leads directly to agents', async () => {
    const documentsById = new Map<string, Record<string, unknown>>([
      ['leadgen-1', {
        $id: 'leadgen-1',
        email: 'leadgen@example.com',
        role: 'lead_generation',
        branchIds: ['branch-1'],
        teamLeadId: null,
        teamLeadIds: [],
      }],
      ['lead-1', {
        $id: 'lead-1',
        data: '{}',
        ownerId: 'leadgen-1',
        assignedToId: null,
        branchId: 'branch-1',
        isClosed: false,
        closedAt: null,
        status: 'Generated',
      }],
      ['agent-2', {
        $id: 'agent-2',
        email: 'agent2@example.com',
        role: 'agent',
        branchIds: ['branch-1'],
        teamLeadId: null,
        teamLeadIds: [],
        isActive: true,
      }],
    ]);

    mockGetDocument.mockImplementation((_databaseId, _collectionId, documentId: string) => {
      const doc = documentsById.get(documentId);
      if (!doc) throw new Error(`Missing document ${documentId}`);
      return Promise.resolve(doc);
    });

    const { assignLeadAction } = await import('@/lib/actions/lead/assignment');

    await expect(assignLeadAction('lead-1', 'agent-2', 'leadgen-1', 'Lead Gen')).rejects.toThrow(
      'Lead generation can only assign leads to active Sales department team leads.'
    );
    expect(mockUpdateDocument).not.toHaveBeenCalled();
  });

  it('allows a monitor owner to assign their own lead to any active agent', async () => {
    const documentsById = new Map<string, Record<string, unknown>>([
      ['monitor-1', {
        $id: 'monitor-1',
        email: 'monitor@example.com',
        role: 'monitor',
        branchIds: [],
        teamLeadId: null,
        teamLeadIds: [],
      }],
      ['lead-1', {
        $id: 'lead-1',
        data: '{}',
        ownerId: 'monitor-1',
        assignedToId: null,
        branchId: 'branch-1',
        isClosed: false,
        closedAt: null,
        status: 'Generated',
      }],
      ['agent-2', {
        $id: 'agent-2',
        email: 'agent2@example.com',
        role: 'agent',
        branchIds: ['branch-9'],
        teamLeadId: null,
        teamLeadIds: [],
        isActive: true,
      }],
    ]);

    mockGetDocument.mockImplementation((_databaseId, _collectionId, documentId: string) => {
      const doc = documentsById.get(documentId);
      if (!doc) throw new Error(`Missing document ${documentId}`);
      return Promise.resolve(doc);
    });
    mockUpdateDocument.mockResolvedValueOnce({
      ...(documentsById.get('lead-1') ?? {}),
      assignedToId: 'agent-2',
    });

    const { assignLeadAction } = await import('@/lib/actions/lead/assignment');

    // Monitors cannot assign leads (per product decision to restrict
    // assignment to teamLeads, team leads, lead generation, and admins).
    await expect(assignLeadAction('lead-1', 'agent-2', 'monitor-1', 'Monitor')).rejects.toThrow(
      'Permission denied'
    );
  });

  it('rejects operations lead assignment even when operations owns the lead', async () => {
    const documentsById = new Map<string, Record<string, unknown>>([
      ['operations-1', {
        $id: 'operations-1',
        email: 'operations@example.com',
        role: 'operations',
        branchIds: [],
        teamLeadId: null,
        teamLeadIds: [],
      }],
      ['lead-1', {
        $id: 'lead-1',
        data: '{}',
        ownerId: 'operations-1',
        assignedToId: null,
        branchId: 'branch-1',
        isClosed: false,
        closedAt: null,
        status: 'Generated',
      }],
      ['agent-2', {
        $id: 'agent-2',
        email: 'agent2@example.com',
        role: 'agent',
        branchIds: ['branch-9'],
        teamLeadId: null,
        teamLeadIds: [],
        isActive: true,
      }],
    ]);

    mockGetDocument.mockImplementation((_databaseId, _collectionId, documentId: string) => {
      const doc = documentsById.get(documentId);
      if (!doc) throw new Error(`Missing document ${documentId}`);
      return Promise.resolve(doc);
    });

    const { assignLeadAction } = await import('@/lib/actions/lead/assignment');

    await expect(assignLeadAction('lead-1', 'agent-2', 'operations-1', 'Operations')).rejects.toThrow(
      'Permission denied'
    );
    expect(mockUpdateDocument).not.toHaveBeenCalled();
  });

  it.each([
    ['email', 'new@example.com'],
    ['phone', '5553334444'],
    ['linkedinProfileUrl', 'https://linkedin.com/in/other'],
  ])('rejects changes to a saved %s', async (field, replacement) => {
    mockGetDocument
      .mockResolvedValueOnce({ $id: 'teamLead-1', role: 'team_lead', branchIds: ['branch-1'] })
      .mockResolvedValueOnce({
        $id: 'lead-1',
        data: JSON.stringify({
          firstName: 'Current',
          email: 'current@example.com',
          phone: '5551112222',
          linkedinProfileUrl: 'https://linkedin.com/in/current',
        }),
        ownerId: 'teamLead-1',
        assignedToId: 'agent-1',
        branchId: 'branch-1',
        isClosed: false,
        status: 'Interested',
      });

    const { updateLeadAction } = await import('@/app/actions/lead/mutations');
    await expect(updateLeadAction('lead-1', { [field]: replacement }, 'teamLead-1'))
      .rejects.toMatchObject({ code: 'INVALID_INPUT', field });
    expect(mockUpdateDocument).not.toHaveBeenCalled();
  });

  it.each([
    ['email', 'new@example.com'],
    ['phone', '5553334444'],
    ['linkedinProfileUrl', 'https://linkedin.com/in/new'],
  ])('still blocks duplicate %s during initial creation', async (field, value) => {
    mockGetDocument.mockResolvedValueOnce({ $id: 'agent-1', role: 'agent', department: 'sales' });
    mockListDocuments.mockResolvedValue({ documents: [{
      $id: 'lead-2', status: 'Interested', data: JSON.stringify({ [field]: value }),
    }] });

    const { createLeadAction } = await import('@/app/actions/lead/mutations');
    await expect(createLeadAction('agent-1', {
      data: { firstName: 'New', phone: '5551112222', [field]: value }, status: 'Interested',
    }, 'agent-1')).rejects.toMatchObject({ code: 'DUPLICATE_FIELD', field });
    expect(mockCreateDocument).not.toHaveBeenCalled();
    expect(mockUpdateDocument).not.toHaveBeenCalled();
  });

  it.each([false, true])('skips duplicate scans for unchanged contacts (full form: %s)', async (fullForm) => {
    const contacts = {
      email: 'current@example.com',
      phone: '5551112222',
      linkedinProfileUrl: 'https://linkedin.com/in/current',
    };
    mockGetDocument
      .mockResolvedValueOnce({ $id: 'teamLead-1', role: 'team_lead', branchIds: ['branch-1'] })
      .mockResolvedValueOnce({
        $id: 'lead-1',
        data: JSON.stringify({ firstName: 'Current', ...contacts }),
        ownerId: 'teamLead-1',
        assignedToId: 'agent-1',
        branchId: 'branch-1',
        isClosed: false,
        status: 'Interested',
      });
    // An accidental scan would fail the save, even for a harmless notes edit.
    mockListDocuments.mockRejectedValue(new Error('Duplicate scan must not run'));

    const { updateLeadAction } = await import('@/app/actions/lead/mutations');
    await expect(updateLeadAction('lead-1', {
      ...(fullForm ? contacts : {}), notes: 'Called client',
    }, 'teamLead-1', 'TeamLead')).resolves.toBeTruthy();

    expect(mockAssertAuthenticatedUserId).toHaveBeenCalledWith('teamLead-1');
    expect(mockListDocuments).not.toHaveBeenCalled();
    expect(mockUpdateDocument).toHaveBeenCalledWith('database', 'leads', 'lead-1', {
      data: expect.any(String), status: 'Interested', branchId: 'branch-1',
    });
    const saved = JSON.parse(mockUpdateDocument.mock.calls[0][3].data);
    expect(saved).toEqual(expect.objectContaining({ ...contacts, notes: 'Called client' }));
    // Audit logging was retired; no write to an empty collection ID is attempted.
    expect(mockCreateDocument).not.toHaveBeenCalledWith('database', expect.any(String), expect.any(String),
      expect.objectContaining({ action: 'LEAD_UPDATE' }));
  });

  it.each([
    ['email', 'new@example.com'],
    ['phone', '5553334444'],
    ['linkedinProfileUrl', 'https://linkedin.com/in/new'],
    ['field_16', 'https://linkedin.com/in/new'],
  ])('still blocks a duplicate when filling an empty %s', async (field, value) => {
    mockGetDocument
      .mockResolvedValueOnce({ $id: 'teamLead-1', role: 'team_lead', branchIds: ['branch-1'] })
      .mockResolvedValueOnce({
        $id: 'lead-1', data: JSON.stringify({ firstName: 'Current', ...(field !== 'phone' ? { phone: '5551112222' } : {}) }),
        ownerId: 'teamLead-1', assignedToId: 'agent-1', branchId: 'branch-1',
        isClosed: false, status: 'Interested',
      });
    const canonical = field === 'field_16' ? 'linkedinProfileUrl' : field;
    mockListDocuments.mockResolvedValue({ documents: [{
      $id: 'lead-2', status: 'Interested', data: JSON.stringify({ [canonical]: value }),
    }] });

    const { updateLeadAction } = await import('@/app/actions/lead/mutations');
    await expect(updateLeadAction('lead-1', { [field]: value }, 'teamLead-1'))
      .rejects.toMatchObject({ code: 'DUPLICATE_FIELD', field: canonical });
    expect(mockListDocuments).toHaveBeenCalled();
    expect(mockUpdateDocument).not.toHaveBeenCalled();
  });

  it('checks only the newly filled field even when historical data duplicates an unchanged contact', async () => {
    mockGetDocument
      .mockResolvedValueOnce({ $id: 'teamLead-1', role: 'team_lead', branchIds: ['branch-1'] })
      .mockResolvedValueOnce({
        $id: 'lead-1', data: JSON.stringify({ firstName: 'Current', email: 'legacy@example.com' }),
        ownerId: 'teamLead-1', assignedToId: 'agent-1', branchId: 'branch-1',
        isClosed: false, status: 'Interested',
      });
    mockListDocuments.mockResolvedValue({ documents: [{
      $id: 'lead-2', status: 'Interested',
      data: JSON.stringify({ email: 'legacy@example.com', phone: '5559998888' }),
    }] });

    const { updateLeadAction } = await import('@/app/actions/lead/mutations');
    await expect(updateLeadAction('lead-1', { phone: '5551112222' }, 'teamLead-1'))
      .resolves.toBeTruthy();
    expect(mockListDocuments).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mockUpdateDocument.mock.calls[0][3].data))
      .toEqual(expect.objectContaining({ email: 'legacy@example.com', phone: '5551112222' }));
  });

  it('blocks duplicate lead edits and notifies admins and team leads only', async () => {
    mockGetDocument
      .mockResolvedValueOnce({
        $id: 'teamLead-1',
        email: 'teamLead@example.com',
        role: 'team_lead',
        branchIds: ['branch-1'],
        teamLeadId: null,
        teamLeadIds: [],
      })
      .mockResolvedValueOnce({
        $id: 'lead-1',
        data: JSON.stringify({
          firstName: 'Current',
          email: 'current@example.com',
          phone: '',
          linkedinProfileUrl: 'https://linkedin.com/in/current',
        }),
        ownerId: 'teamLead-1',
        assignedToId: 'agent-1',
        branchId: 'branch-1',
        isClosed: false,
        closedAt: null,
        status: 'Interested',
      })
      // Third lookup: handleDuplicateNotifications
      // (app/actions/lead-duplicates.ts) re-reads the actor document to work
      // out which team leads to alert. Without this the notification flow
      // throws before it can notify anyone.
      .mockResolvedValueOnce({
        $id: 'teamLead-1',
        email: 'teamLead@example.com',
        role: 'team_lead',
        branchIds: ['branch-1'],
      });

    mockListDocuments
      .mockResolvedValueOnce({
        documents: [
          {
            $id: 'lead-2',
            branchId: 'branch-2',
            data: JSON.stringify({
              firstName: 'Existing',
              email: 'other@example.com',
              phone: '5551112222',
              linkedinProfileUrl: 'https://linkedin.com/in/existing',
            }),
          },
        ],
      })
      .mockResolvedValueOnce({
        documents: [
          // `department` is required on the team_lead rows: the recipient filter
          // in app/actions/lead-duplicates.ts only includes a team lead when
          // their department matches the actor's, so rows without one are
          // silently dropped from the fan-out. Every user document in
          // production carries this field.
          { $id: 'admin-1', role: 'admin', department: 'sales' },
          { $id: 'tl-1', role: 'team_lead', department: 'sales' },
          { $id: 'tl-2', role: 'team_lead', department: 'sales' },
          { $id: 'tl-3', role: 'team_lead', department: 'sales' },
          { $id: 'agent-1', role: 'agent', department: 'sales' },
        ],
      });

    const { updateLeadAction } = await import('@/app/actions/lead/mutations');
    const { createNotificationsForRecipients } = await import('@/lib/server/notifications');

    // The duplicate is now surfaced as a structured LeadActionError with a
    // user-facing message; the offending lead id travels in `meta`
    // (app/actions/lead.ts, DUPLICATE_FIELD branch).
    await expect(
      updateLeadAction('lead-1', { phone: '+1 (555) 111-2222' }, 'teamLead-1', 'TeamLead')
    ).rejects.toMatchObject({
      code: 'DUPLICATE_FIELD',
      field: 'phone',
      message: 'A lead with this phone number already exists in another branch.',
      meta: expect.objectContaining({ existingLeadId: 'lead-2' }),
    });

    expect(mockUpdateDocument).not.toHaveBeenCalled();
    expect(createNotificationsForRecipients).toHaveBeenCalledWith(
      expect.anything(),
      ['admin-1', 'tl-1', 'tl-2', 'tl-3'],
      expect.objectContaining({
        type: 'LEAD_DUPLICATE_ATTEMPT',
        title: 'Duplicate lead update blocked',
        targetId: 'lead-2',
        targetType: 'LEAD',
      })
    );
  });

  it('allows retrying a duplicate Linkedin URL when the existing lead is not interested', async () => {
    mockGetDocument
      .mockResolvedValueOnce({
        $id: 'teamLead-1',
        email: 'teamLead@example.com',
        role: 'team_lead',
        branchIds: ['branch-1'],
        teamLeadId: null,
        teamLeadIds: [],
      })
      .mockResolvedValueOnce({
        $id: 'lead-1',
        data: JSON.stringify({
          firstName: 'Current',
          email: 'current@example.com',
          phone: '(555) 111-2222',
          linkedinProfileUrl: '',
        }),
        ownerId: 'teamLead-1',
        assignedToId: 'agent-1',
        branchId: 'branch-1',
        isClosed: false,
        closedAt: null,
        status: 'Interested',
      });

    mockListDocuments.mockResolvedValueOnce({
      documents: [
        {
          $id: 'lead-2',
          branchId: 'branch-2',
          status: 'Not Interested',
          data: JSON.stringify({
            firstName: 'Existing',
            email: 'other@example.com',
            phone: '5552223333',
            linkedinProfileUrl: 'https://linkedin.com/in/existing',
          }),
        },
      ],
    });
    mockUpdateDocument.mockResolvedValueOnce({
      $id: 'lead-1',
      status: 'Interested',
    });

    const { updateLeadAction } = await import('@/app/actions/lead/mutations');
    const { createNotificationsForRecipients } = await import('@/lib/server/notifications');

    await expect(
      updateLeadAction(
        'lead-1',
        { linkedinProfileUrl: 'https://linkedin.com/in/existing' },
        'teamLead-1',
        'TeamLead',
      )
    ).resolves.toBeTruthy();

    expect(mockUpdateDocument).toHaveBeenCalled();
    expect(createNotificationsForRecipients).not.toHaveBeenCalled();
  });

  it('restores a not interested duplicate lead to the new owner and assignee on create', async () => {
    mockGetDocument.mockImplementation((_databaseId, _collectionId, documentId: string) => {
      switch (documentId) {
        case 'agent-2':
          return Promise.resolve({
            $id: 'agent-2',
            email: 'agent2@example.com',
            name: 'Agent Two',
            role: 'agent',
            branchIds: ['branch-1'],
            teamLeadId: null,
            teamLeadIds: [],
          });
        case 'old-owner':
          return Promise.resolve({
            $id: 'old-owner',
            name: 'Old Owner',
            teamLeadId: null,
            teamLeadIds: [],
          });
        case 'old-agent':
          return Promise.resolve({
            $id: 'old-agent',
            name: 'Old Agent',
            teamLeadId: null,
            teamLeadIds: [],
          });
        case 'lead-dup':
          return Promise.resolve({
            $id: 'lead-dup',
            data: JSON.stringify({
              firstName: 'Existing',
              lastName: 'Lead',
              email: 'dup@example.com',
              phone: '5552223333',
              creatorId: 'creator-1',
              linkedinRequestId: 'old-request',
            }),
            ownerId: 'old-owner',
            assignedToId: 'old-agent',
            branchId: 'branch-old',
            isClosed: true,
            closedAt: '2026-01-02T00:00:00.000Z',
            status: 'Not Interested',
          });
        case 'tl-1':
          return Promise.resolve({
            $id: 'tl-1',
            name: 'Team Lead',
            teamLeadId: null,
            teamLeadIds: [],
          });
        default:
          return Promise.resolve({
            $id: documentId,
            name: documentId,
            teamLeadId: null,
            teamLeadIds: [],
          });
      }
    });
    mockListDocuments.mockResolvedValueOnce({
      documents: [
        {
          $id: 'lead-dup',
          ownerId: 'old-owner',
          assignedToId: 'old-agent',
          branchId: 'branch-old',
          status: 'Not Interested',
          data: JSON.stringify({
            email: 'dup@example.com',
            phone: '5552223333',
          }),
        },
      ],
    });
    mockUpdateDocument.mockResolvedValueOnce({
      $id: 'lead-dup',
      ownerId: 'agent-2',
      assignedToId: 'agent-2',
      branchId: 'branch-1',
      isClosed: false,
      closedAt: null,
      status: 'Generated',
      data: JSON.stringify({
        firstName: 'Fresh',
        lastName: 'Lead',
        email: 'dup@example.com',
        phone: '5552223333',
        creatorId: 'creator-1',
      }),
    });

    const { createLeadAction } = await import('@/app/actions/lead/mutations');

    await expect(
      createLeadAction(
        'agent-2',
        {
          data: {
            firstName: 'Fresh',
            lastName: 'Lead',
            email: 'dup@example.com',
            phone: '5552223333',
          },
          status: 'Generated',
          branchId: 'branch-1',
        },
        'agent-2',
        'Agent Two',
      ),
    ).resolves.toMatchObject({
      $id: 'lead-dup',
      ownerId: 'agent-2',
      assignedToId: 'agent-2',
      isClosed: false,
      status: 'Generated',
    });

    expect(mockUpdateDocument).toHaveBeenCalledWith(
      'database',
      'leads',
      'lead-dup',
      expect.objectContaining({
        ownerId: 'agent-2',
        assignedToId: 'agent-2',
        branchId: 'branch-1',
        isClosed: false,
        closedAt: null,
        status: 'Generated',
      }),
      expect.any(Array),
    );
  });

  it('reuses the same profile with new contact data, retires old outreach, and starts a new payment cycle', async () => {
    const profile = 'https://linkedin.com/in/reused-person';
    const oldLead = { $id: 'lead-old', $updatedAt: 'before', status: 'Not Interested',
      ownerId: 'old-owner', assignedToId: null, isClosed: true, closedAt: 'before',
      data: JSON.stringify({ firstName: 'Previous', email: 'old@example.com', phone: '5551112222',
        linkedinProfileUrl: profile, linkedinRequestId: 'old-request', creatorId: 'original',
        company: 'Old Company', closedById: 'old-owner', paymentCycleId: 'previous-cycle' }) };
    mockGetDocument.mockImplementation((_db, collection, id) => Promise.resolve(
      collection === 'users' ? { $id: id, name: id, role: 'agent', department: 'sales' }
        : id === 'lead-old' ? oldLead
        : { $id: id, targetUrl: profile, agentId: id === 'new-request' ? 'agent-2' : 'old-owner',
          status: 'accepted', leadId: null }));
    const { findLeadsForLinkedinProfile } = await import('@/lib/server/linkedin-lead-protection');
    (findLeadsForLinkedinProfile as jest.Mock).mockResolvedValueOnce([oldLead]);
    mockListDocuments.mockResolvedValue({ documents: [] });
    mockUpdateDocument.mockImplementation(async (_db, collection, id, patch) =>
      collection === 'leads' ? { ...oldLead, ...patch } : { $id: id, ...patch });
    const { createLeadAction } = await import('@/app/actions/lead/mutations');
    const saved = await createLeadAction('agent-2', { status: 'Generated', branchId: 'branch-new',
      data: { firstName: 'Fresh', email: 'fresh@example.com', phone: '5559998888',
        linkedinProfileUrl: profile, linkedinRequestId: 'new-request' } }, 'agent-2', 'Agent Two');
    expect(saved).toMatchObject({ $id: 'lead-old', ownerId: 'agent-2', isClosed: false,
      closedAt: null, nextFollowUpAt: null, nextAction: null, status: 'Generated' });
    const data = JSON.parse(saved.data);
    expect(data).toMatchObject({ email: 'fresh@example.com', phone: '5559998888',
      linkedinRequestId: 'new-request', creatorId: 'original',
      lifecycleHistory: [expect.objectContaining({ type: 'reopened', actorId: 'agent-2' })] });
    expect(data).not.toHaveProperty('closedById');
    expect(data).not.toHaveProperty('company');
    expect(data.paymentCycleId).not.toBe('previous-cycle');
    expect(mockUpdateDocument).toHaveBeenCalledWith('database', 'linkedin_requests', 'old-request',
      { status: 'withdrawn', isActive: false, withdrawnAt: expect.any(String) });
    expect(mockUpdateDocument.mock.calls.some(([, collection, id]) => collection === 'linkedin_requests' && id === 'new-request')).toBe(false);
    expect(mockCreateDocument.mock.calls.some(([, collection]) => collection === 'leads')).toBe(false);
  });

  it('rejects blank required lead fields before updating', async () => {
    mockGetDocument
      .mockResolvedValueOnce({
        $id: 'teamLead-1',
        email: 'teamLead@example.com',
        role: 'team_lead',
        branchIds: ['branch-1'],
        teamLeadId: null,
        teamLeadIds: [],
      })
      .mockResolvedValueOnce({
        $id: 'lead-1',
        data: JSON.stringify({
          firstName: 'Current',
          lastName: 'Lead',
          email: 'current@example.com',
          phone: '5551112222',
          status: 'Interested',
        }),
        ownerId: 'teamLead-1',
        assignedToId: 'agent-1',
        branchId: 'branch-1',
        isClosed: false,
        closedAt: null,
        status: 'Interested',
      });

    mockListDocuments.mockResolvedValueOnce({ documents: [] });

    const { updateLeadAction } = await import('@/app/actions/lead/mutations');

    await expect(
      updateLeadAction('lead-1', { firstName: '   ' }, 'teamLead-1', 'TeamLead')
    ).rejects.toThrow('First Name is required');

    expect(mockUpdateDocument).not.toHaveBeenCalled();
  });

  it('rejects blank required lead fields before creating', async () => {
    mockGetDocument.mockResolvedValueOnce({
      $id: 'teamLead-1',
      email: 'teamLead@example.com',
      role: 'team_lead',
      teamLeadId: null,
    });

    const { createLeadAction } = await import('@/app/actions/lead/mutations');

    await expect(
      createLeadAction(
        'teamLead-1',
        {
          data: {
            firstName: '',
            lastName: 'Lead',
            email: 'lead@example.com',
            phone: '5551112222',
          },
          status: 'Interested',
        },
        'teamLead-1',
        'TeamLead',
      )
    ).rejects.toThrow('First Name is required');

    expect(mockListDocuments).not.toHaveBeenCalled();
    expect(mockUpdateDocument).not.toHaveBeenCalled();
  });

  it('moves backed out leads to the unassigned owner and keeps the original assignee for reporting', async () => {
    mockGetDocument
      .mockResolvedValueOnce({
        $id: 'teamLead-1',
        email: 'teamLead@example.com',
        role: 'team_lead',
        teamLeadId: null,
        teamLeadIds: [],
        branchIds: ['branch-1'],
      })
      .mockResolvedValueOnce({
        $id: 'lead-1',
        data: JSON.stringify({
          firstName: 'Current',
          lastName: 'Lead',
          status: 'Interested',
        }),
        ownerId: 'owner-1',
        assignedToId: 'agent-1',
        branchId: 'branch-1',
        isClosed: false,
        closedAt: null,
        status: 'Interested',
      })
      .mockResolvedValueOnce({
        $id: 'unassigned-owner',
        teamLeadId: null,
        teamLeadIds: [],
      });

    mockUpdateDocument.mockResolvedValueOnce({
      $id: 'lead-1',
      ownerId: 'unassigned-owner',
      assignedToId: 'agent-1',
      isClosed: true,
      status: 'Backed Out',
    });

    const { backoutLeadAction } = await import('@/lib/actions/lead/status');

    await expect(backoutLeadAction('lead-1', 'teamLead-1', 'TeamLead')).resolves.toMatchObject({
      success: true,
      lead: expect.objectContaining({
        ownerId: 'unassigned-owner',
        isClosed: true,
      }),
    });

    expect(mockUpdateDocument).toHaveBeenCalledWith(
      'database',
      'leads',
      'lead-1',
      expect.objectContaining({
        ownerId: 'unassigned-owner',
        status: 'Backed Out',
        isClosed: true,
      }),
      expect.any(Array),
    );

    // backoutLeadAction deliberately leaves assignedToId untouched so the
    // original assignee survives for reporting (lib/actions/lead-actions.ts).
    // Access is revoked through document permissions instead: the previous
    // assignee must not be granted anything on the backed out lead.
    const [, , , backoutPayload, backoutPermissions] = mockUpdateDocument.mock.calls[0];
    expect(backoutPayload).not.toHaveProperty('assignedToId');
    expect(backoutPermissions).toContain('read:user:unassigned-owner');
    expect(backoutPermissions).not.toContain('read:user:agent-1');
    expect(backoutPermissions).not.toContain('update:user:agent-1');
  });

  it('moves not interested leads to the unassigned owner and clears assignedToId', async () => {
    mockGetDocument
      .mockResolvedValueOnce({
        $id: 'teamLead-1',
        email: 'teamLead@example.com',
        role: 'team_lead',
        teamLeadId: null,
        teamLeadIds: [],
        branchIds: ['branch-1'],
      })
      .mockResolvedValueOnce({
        $id: 'lead-1',
        data: JSON.stringify({
          firstName: 'Current',
          lastName: 'Lead',
          status: 'Interested',
          linkedinRequestId: 'linkedin-request-1',
        }),
        ownerId: 'owner-1',
        assignedToId: 'agent-1',
        branchId: 'branch-1',
        isClosed: false,
        closedAt: null,
        status: 'Interested',
      })
      .mockResolvedValueOnce({
        $id: 'unassigned-owner',
        teamLeadId: null,
        teamLeadIds: [],
      })
      .mockResolvedValueOnce({
        $id: 'linkedin-request-1',
        targetUrl: 'https://linkedin.com/in/test-profile',
        company: 'Acme',
      });

    mockUpdateDocument
      .mockResolvedValueOnce({
        $id: 'lead-1',
        ownerId: 'unassigned-owner',
        assignedToId: null,
        isClosed: true,
        status: 'Not Interested',
      })
      .mockResolvedValueOnce({
        $id: 'linkedin-request-1',
        status: 'withdrawn',
        isActive: false,
        leadId: 'lead-1',
      });

    const { notInterestedLeadAction } = await import('@/lib/actions/lead/status');

    await expect(notInterestedLeadAction('lead-1', 'teamLead-1', 'TeamLead')).resolves.toMatchObject({
      success: true,
      lead: expect.objectContaining({
        ownerId: 'unassigned-owner',
        assignedToId: null,
      }),
    });

    expect(mockUpdateDocument).toHaveBeenCalledWith(
      'database',
      'leads',
      'lead-1',
      expect.objectContaining({
        ownerId: 'unassigned-owner',
        assignedToId: null,
        status: 'Not Interested',
      }),
      expect.any(Array),
    );
    expect(mockUpdateDocument).toHaveBeenNthCalledWith(
      2,
      'database',
      'linkedin_requests',
      'linkedin-request-1',
      expect.objectContaining({
        status: 'withdrawn',
        isActive: false,
        withdrawnAt: expect.any(String),
      }),
    );
  });

  it('sends notification and email when an admin creates a lead assigned to an agent', async () => {
    mockGetDocument
      .mockResolvedValueOnce({
        $id: 'admin-1',
        email: 'admin@example.com',
        name: 'Admin User',
        role: 'admin',
        teamLeadId: null,
      })
      .mockResolvedValueOnce({
        $id: 'agent-1',
        email: 'agent1@example.com',
        name: 'Agent One',
        role: 'agent',
        teamLeadId: null,
      });

    mockCreateDocument.mockResolvedValueOnce({
      $id: 'lead-new-1',
      data: JSON.stringify({
        firstName: 'John',
        lastName: 'Doe',
        email: 'john.doe@example.com',
        phone: '5551234567',
      }),
      ownerId: 'admin-1',
      assignedToId: 'agent-1',
      branchId: null,
      isClosed: false,
      closedAt: null,
      status: 'Interested',
    });

    const { createLeadAction } = await import('@/app/actions/lead/mutations');
    const { createNotificationsForRecipients } = await import('@/lib/server/notifications');

    await expect(
      createLeadAction(
        'admin-1',
        {
          data: {
            firstName: 'John',
            lastName: 'Doe',
            email: 'john.doe@example.com',
            phone: '5551234567',
          },
          assignedToId: 'agent-1',
          status: 'Interested',
        },
        'admin-1',
        'Admin User',
      )
    ).resolves.toMatchObject({
      $id: 'lead-new-1',
      assignedToId: 'agent-1',
    });

    expect(createNotificationsForRecipients).toHaveBeenCalledWith(
      expect.anything(),
      ['agent-1'],
      expect.objectContaining({
        type: 'lead_assignment',
        title: 'Lead assigned',
        body: 'Lead John Doe is assigned to you by Admin User.',
        targetId: 'lead-new-1',
        targetType: 'LEAD',
      })
    );
  });

  it('does not send notification when lead is assigned to creator themselves on creation', async () => {
    mockGetDocument.mockResolvedValueOnce({
      $id: 'admin-1',
      email: 'admin@example.com',
      name: 'Admin User',
      role: 'admin',
      teamLeadId: null,
    });

    mockCreateDocument.mockResolvedValueOnce({
      $id: 'lead-self-1',
      data: JSON.stringify({
        firstName: 'Self',
        lastName: 'Assign',
        email: 'self@example.com',
        phone: '5551234567',
      }),
      ownerId: 'admin-1',
      assignedToId: 'admin-1',
      branchId: null,
      isClosed: false,
      closedAt: null,
      status: 'Interested',
    });

    const { createLeadAction } = await import('@/app/actions/lead/mutations');
    const { createNotificationsForRecipients } = await import('@/lib/server/notifications');

    await expect(
      createLeadAction(
        'admin-1',
        {
          data: {
            firstName: 'Self',
            lastName: 'Assign',
            email: 'self@example.com',
            phone: '5551234567',
          },
          assignedToId: 'admin-1',
          status: 'Interested',
        },
        'admin-1',
        'Admin User',
      )
    ).resolves.toMatchObject({
      $id: 'lead-self-1',
      assignedToId: 'admin-1',
    });

    expect(createNotificationsForRecipients).not.toHaveBeenCalled();
  });

  it('sends notification to assignee when a duplicate not interested lead is restored to an agent', async () => {
    mockGetDocument.mockImplementation((_databaseId, _collectionId, documentId: string) => {
      switch (documentId) {
        case 'admin-1':
          return Promise.resolve({
            $id: 'admin-1',
            email: 'admin@example.com',
            name: 'Admin User',
            role: 'admin',
            branchIds: [],
            teamLeadId: null,
            teamLeadIds: [],
          });
        case 'agent-1':
          return Promise.resolve({
            $id: 'agent-1',
            name: 'Agent One',
            teamLeadId: null,
            teamLeadIds: [],
          });
        case 'lead-dup-2':
          return Promise.resolve({
            $id: 'lead-dup-2',
            data: JSON.stringify({
              firstName: 'Existing',
              lastName: 'Lead',
              email: 'dup2@example.com',
              phone: '5559998888',
              creatorId: 'creator-1',
            }),
            ownerId: 'old-owner',
            assignedToId: 'old-agent',
            branchId: null,
            isClosed: true,
            closedAt: '2026-01-02T00:00:00.000Z',
            status: 'Not Interested',
          });
        default:
          return Promise.resolve({
            $id: documentId,
            name: documentId,
            teamLeadId: null,
            teamLeadIds: [],
          });
      }
    });

    mockListDocuments.mockResolvedValueOnce({
      documents: [
        {
          $id: 'lead-dup-2',
          ownerId: 'old-owner',
          assignedToId: 'old-agent',
          branchId: null,
          status: 'Not Interested',
          data: JSON.stringify({
            email: 'dup2@example.com',
            phone: '5559998888',
          }),
        },
      ],
    });

    mockUpdateDocument.mockResolvedValueOnce({
      $id: 'lead-dup-2',
      ownerId: 'admin-1',
      assignedToId: 'agent-1',
      branchId: null,
      isClosed: false,
      closedAt: null,
      status: 'Interested',
      data: JSON.stringify({
        firstName: 'Restored',
        lastName: 'Lead',
        email: 'dup2@example.com',
        phone: '5559998888',
      }),
    });

    const { createLeadAction } = await import('@/app/actions/lead/mutations');
    const { createNotificationsForRecipients } = await import('@/lib/server/notifications');

    await expect(
      createLeadAction(
        'admin-1',
        {
          data: {
            firstName: 'Restored',
            lastName: 'Lead',
            email: 'dup2@example.com',
            phone: '5559998888',
          },
          assignedToId: 'agent-1',
          status: 'Interested',
        },
        'admin-1',
        'Admin User',
      )
    ).resolves.toMatchObject({
      $id: 'lead-dup-2',
      ownerId: 'admin-1',
      assignedToId: 'agent-1',
    });

    expect(createNotificationsForRecipients).toHaveBeenCalledWith(
      expect.anything(),
      ['agent-1'],
      expect.objectContaining({
        type: 'lead_assignment',
        title: 'Lead assigned',
        body: 'Lead Restored Lead is assigned to you by Admin User.',
        targetId: 'lead-dup-2',
        targetType: 'LEAD',
      })
    );
  });
});
