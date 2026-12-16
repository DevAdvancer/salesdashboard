jest.mock('@/lib/server/reporting-calendar', () => ({ readReportingWindows: jest.fn(async () => []) }));
export {};
jest.mock('@/lib/server/client-payment-reconciliation', () => ({
  readReconciledPaymentDocuments: async (_databases: unknown, documents: unknown[]) => documents,
}));

const mockAssertAuthenticatedUserId = jest.fn();
const mockCreateAdminClient = jest.fn();
const mockGetDocument = jest.fn();
const mockListDocuments = jest.fn();
const mockCreateDocument = jest.fn();
const mockUpdateDocument = jest.fn();

jest.mock("@/lib/server/current-user", () => ({
  assertAuthenticatedUserId: (...args: unknown[]) =>
    mockAssertAuthenticatedUserId(...args),
}));

jest.mock("@/lib/server/appwrite", () => ({
  createAdminClient: () => mockCreateAdminClient(),
}));


jest.mock("node-appwrite", () => ({
  ID: {
    unique: jest.fn(() => "unique-id"),
  },
  Query: {
    orderDesc: jest.fn((key) => `orderDesc:${key}`),
    equal: jest.fn((key, value) => `equal:${key}:${JSON.stringify(value)}`),
    limit: jest.fn((limit) => `limit:${limit}`),
    or: jest.fn((conditions) => `or:${conditions.join("|")}`),
  },
}));

describe("client payment action authorization", () => {
  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    mockGetDocument.mockReset();
    mockListDocuments.mockReset();
    mockListDocuments.mockResolvedValue({ documents: [] });
    mockCreateDocument.mockReset();
    mockUpdateDocument.mockReset();
    mockCreateAdminClient.mockReset();
    mockAssertAuthenticatedUserId.mockReset();
    process.env.NEXT_PUBLIC_APPWRITE_DATABASE_ID = "database";
    process.env.NEXT_PUBLIC_APPWRITE_USERS_COLLECTION_ID = "users";
    process.env.NEXT_PUBLIC_APPWRITE_LEADS_COLLECTION_ID = "leads";
    process.env.NEXT_PUBLIC_APPWRITE_CLIENT_PAYMENTS_COLLECTION_ID = "payments";

    mockAssertAuthenticatedUserId.mockResolvedValue({ $id: "monitor-1" });
    mockCreateAdminClient.mockResolvedValue({
      databases: {
        getDocument: mockGetDocument,
        listDocuments: mockListDocuments,
        createDocument: mockCreateDocument,
        updateDocument: mockUpdateDocument,
      },
    });
  });

  it("allows monitor to read any client payment record", async () => {
    mockGetDocument
      .mockResolvedValueOnce({
        $id: "monitor-1",
        name: "Monitor",
        email: "monitor@example.com",
        role: "monitor",
        branchIds: [],
      })
      .mockResolvedValueOnce({
        $id: "lead-1",
        ownerId: "owner-1",
        assignedToId: "agent-1",
        branchId: "branch-9",
      });
    mockListDocuments.mockResolvedValueOnce({
      documents: [
        {
          $id: "payment-1",
          leadId: "lead-1",
          personalDetails: "{}",
          paymentPlan: JSON.stringify({
            percent: 20,
            months: 4,
            upfrontAmount: 1000,
          }),
          updates: "[]",
          status: "partially_paid",
          createdAt: "2026-06-01T00:00:00.000Z",
        },
      ],
    });

    const { getClientPaymentRecordAction } = await import(
      "@/app/actions/client-payments/record"
    );

    await expect(
      getClientPaymentRecordAction("monitor-1", "lead-1"),
    ).resolves.toMatchObject({
      $id: "payment-1",
      leadId: "lead-1",
      status: "partially_paid",
    });
  });

  it('uses fresh, lead-scoped source reads for history instead of settled collection caches', async () => {
    process.env.NEXT_PUBLIC_APPWRITE_PREVIOUS_FOLLOWUPS_PAYMENTS_COLLECTION_ID = 'followups';
    mockGetDocument.mockResolvedValueOnce({ $id: 'admin', name: 'Admin', role: 'admin' })
      .mockResolvedValueOnce({ $id: 'lead-1', ownerId: 'admin' });
    const freshList = jest.fn(async (_db, collection) => ({ documents: collection === 'payments' ? [{
      $id: 'payment', leadId: 'lead-1', updates: '[]', createdAt: '2026-06-01T00:00:00Z',
    }] : [{ $id: 'followup', leadId: 'lead-1', amount: 0, paymentRemark: 'Awaiting payment',
      createdByName: 'Agent', createdAt: '2026-10-21T14:00:00Z', date: '2026-10-21' }] }));
    mockCreateAdminClient.mockResolvedValue({ databases: {
      getDocument: mockGetDocument, listDocuments: mockListDocuments,
      uncachedReads: { listDocuments: freshList, getDocument: jest.fn(async (_db, collection, id) => collection === 'users'
        ? { $id: id, name: 'Admin', role: 'admin' } : { $id: id, data: '{}' }) },
    } });
    const { getClientPaymentRecordAction } = await import('@/app/actions/client-payments/record');
    const history = await getClientPaymentRecordAction('admin', 'lead-1');
    expect(history?.followupUpdates).toEqual([expect.objectContaining({ id: 'followup', amount: 0, note: 'Awaiting payment' })]);
    expect(mockListDocuments).not.toHaveBeenCalled();
    expect(freshList).toHaveBeenCalledWith('database', 'followups', expect.arrayContaining(['equal:leadId:"lead-1"']));
    expect(freshList).toHaveBeenCalledTimes(2);
  });

  it('does not read payment or follow-up history for a lead the agent cannot access', async () => {
    mockGetDocument.mockResolvedValueOnce({ $id: 'agent', role: 'agent' })
      .mockResolvedValueOnce({ $id: 'lead-1', ownerId: 'other', assignedToId: 'other', $permissions: [] });
    const { getClientPaymentRecordAction } = await import('@/app/actions/client-payments/record');
    await expect(getClientPaymentRecordAction('agent', 'lead-1')).rejects.toThrow('Not authorized');
    expect(mockListDocuments).not.toHaveBeenCalled();
  });

  // This test previously asserted that monitors are rejected. That expectation
  // was written on 2026-06-08 (b53b743) and superseded on 2026-06-24 by 8154088,
  // "fixed the issue that was breaking for the auth for monitor role user",
  // which deliberately allows monitor to mutate. assertCanMutateClientPayments
  // in app/actions/client-payments.ts carries the reasoning: a monitor may close
  // a lead, and closing a lead upserts the matching client payment record.
  // `operations` stays read-only and is covered by the next test.
  //
  // NOTE: CLAUDE.md still documents monitor as having "no mutation privileges",
  // which contradicts the shipped behaviour. The code is newer and explicit, so
  // this test follows the code; the documentation needs correcting.
  it("allows monitor client payment mutations, unlike operations", async () => {
    mockGetDocument
      .mockResolvedValueOnce({
        $id: "monitor-1",
        name: "Monitor",
        email: "monitor@example.com",
        role: "monitor",
        branchIds: [],
      })
      .mockResolvedValueOnce({
        $id: "lead-1",
        ownerId: "owner-1",
        assignedToId: "agent-1",
        branchId: "branch-9",
      });

    mockListDocuments.mockResolvedValueOnce({
      documents: [
        {
          $id: "payment-1",
          leadId: "lead-1",
          personalDetails: "{}",
          paymentPlan: JSON.stringify({ percent: 20, months: 4, upfrontAmount: 1000 }),
          updates: "[]",
          status: "partially_paid",
          createdAt: "2026-06-01T00:00:00.000Z",
        },
      ],
    });
    mockUpdateDocument.mockResolvedValueOnce({
      $id: "payment-1",
      leadId: "lead-1",
      personalDetails: "{}",
      paymentPlan: JSON.stringify({ percent: 20, months: 4, upfrontAmount: 1000 }),
      updates: "[]",
      status: "fully_paid",
      createdAt: "2026-06-01T00:00:00.000Z",
    });

    const { addClientPaymentUpdateAction } = await import(
      "@/app/actions/client-payments/record"
    );

    await expect(
      addClientPaymentUpdateAction({
        actorId: "monitor-1",
        leadId: "lead-1",
        status: "fully_paid",
        note: "Paid",
      }),
    ).resolves.toMatchObject({ $id: "payment-1" });

    expect(mockUpdateDocument).toHaveBeenCalledTimes(1);
    const updateCall = mockUpdateDocument.mock.calls[0];
    const payload = updateCall[updateCall.length - 1] as { updates?: string };
    const parsed = JSON.parse(payload.updates!);
    expect(parsed[0]).toMatchObject({ status: "fully_paid", actorId: "monitor-1" });
  });

  it("allows operations to read any client payment record", async () => {
    mockGetDocument
      .mockResolvedValueOnce({
        $id: "operations-1",
        name: "Operations",
        email: "operations@example.com",
        role: "operations",
        branchIds: [],
      })
      .mockResolvedValueOnce({
        $id: "lead-1",
        ownerId: "owner-1",
        assignedToId: "agent-1",
        branchId: "branch-9",
      });
    mockListDocuments.mockResolvedValueOnce({
      documents: [
        {
          $id: "payment-1",
          leadId: "lead-1",
          personalDetails: "{}",
          paymentPlan: JSON.stringify({
            percent: 20,
            months: 4,
            upfrontAmount: 1000,
          }),
          updates: "[]",
          status: "partially_paid",
          createdAt: "2026-06-01T00:00:00.000Z",
        },
      ],
    });

    const { getClientPaymentRecordAction } = await import(
      "@/app/actions/client-payments/record"
    );

    await expect(
      getClientPaymentRecordAction("operations-1", "lead-1"),
    ).resolves.toMatchObject({
      $id: "payment-1",
      leadId: "lead-1",
      status: "partially_paid",
    });
  });

  it("rejects operations client payment mutations", async () => {
    mockGetDocument
      .mockResolvedValueOnce({
        $id: "operations-1",
        name: "Operations",
        email: "operations@example.com",
        role: "operations",
        branchIds: [],
      })
      .mockResolvedValueOnce({
        $id: "lead-1",
        ownerId: "owner-1",
        assignedToId: "agent-1",
        branchId: "branch-9",
      });

    const { addClientPaymentUpdateAction } = await import(
      "@/app/actions/client-payments/record"
    );

    await expect(
      addClientPaymentUpdateAction({
        actorId: "operations-1",
        leadId: "lead-1",
        status: "fully_paid",
        note: "Paid",
      }),
    ).rejects.toThrow("Not authorized");

    expect(mockUpdateDocument).not.toHaveBeenCalled();
    expect(mockCreateDocument).not.toHaveBeenCalled();
  });
});

describe("client payment amount persistence and report", () => {
  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    mockGetDocument.mockReset();
    mockListDocuments.mockReset();
    mockCreateDocument.mockReset();
    mockUpdateDocument.mockReset();
    mockCreateAdminClient.mockReset();
    mockAssertAuthenticatedUserId.mockReset();
    process.env.NEXT_PUBLIC_APPWRITE_DATABASE_ID = "database";
    process.env.NEXT_PUBLIC_APPWRITE_USERS_COLLECTION_ID = "users";
    process.env.NEXT_PUBLIC_APPWRITE_LEADS_COLLECTION_ID = "leads";
    process.env.NEXT_PUBLIC_APPWRITE_CLIENT_PAYMENTS_COLLECTION_ID = "payments";

    mockAssertAuthenticatedUserId.mockResolvedValue({ $id: "admin-1" });
    mockCreateAdminClient.mockResolvedValue({
      databases: {
        getDocument: mockGetDocument,
        listDocuments: mockListDocuments,
        createDocument: mockCreateDocument,
        updateDocument: mockUpdateDocument,
      },
    });
  });

  it("rejects a client details update that changes a saved lead email", async () => {
    mockGetDocument.mockImplementation((_databaseId, collectionId) => Promise.resolve(
      collectionId === "users"
        ? { $id: "admin-1", name: "Admin", role: "admin", branchIds: [] }
        : { $id: "lead-1", data: JSON.stringify({ email: "saved@example.com" }) },
    ));
    mockListDocuments.mockResolvedValue({ documents: [{
      $id: "payment-1",
      leadId: "lead-1",
      personalDetails: "{}",
      paymentPlan: "{}",
      updates: "[]",
      status: "partially_paid",
    }] });

    const { updateClientPersonalDetailsAction } = await import(
      "@/app/actions/client-payments/record"
    );
    await expect(updateClientPersonalDetailsAction({
      actorId: "admin-1",
      leadId: "lead-1",
      personalDetails: { email: "changed@example.com" },
    })).rejects.toThrow("Email cannot be changed");
    expect(mockUpdateDocument).not.toHaveBeenCalled();
  });

  it("persists amount on addClientPaymentUpdateAction for admin", async () => {
    mockGetDocument
      .mockResolvedValueOnce({
        $id: "admin-1",
        name: "Admin",
        email: "admin@example.com",
        role: "admin",
        branchIds: [],
      })
      .mockResolvedValueOnce({
        $id: "lead-1",
        ownerId: "owner-1",
        assignedToId: "agent-1",
        branchId: "branch-9",
      });
    mockListDocuments.mockResolvedValueOnce({
      documents: [
        {
          $id: "payment-1",
          leadId: "lead-1",
          personalDetails: "{}",
          paymentPlan: JSON.stringify({
            percent: 20,
            months: 4,
            upfrontAmount: 1000,
          }),
          updates: "[]",
          status: "partially_paid",
          createdAt: "2026-06-01T00:00:00.000Z",
        },
      ],
    });
    mockUpdateDocument.mockResolvedValueOnce({
      $id: "payment-1",
      leadId: "lead-1",
      personalDetails: "{}",
      paymentPlan: JSON.stringify({
        percent: 20,
        months: 4,
        upfrontAmount: 1000,
      }),
      updates: "[]",
      status: "partially_paid",
      createdAt: "2026-06-01T00:00:00.000Z",
    });

    const { addClientPaymentUpdateAction } = await import(
      "@/app/actions/client-payments/record"
    );

    await expect(
      addClientPaymentUpdateAction({
        actorId: "admin-1",
        leadId: "lead-1",
        status: "partially_paid",
        note: "Paid $500",
        amount: 500,
      }),
    ).resolves.toMatchObject({ $id: "payment-1" });

    expect(mockUpdateDocument).toHaveBeenCalledTimes(1);
    const updateCall = mockUpdateDocument.mock.calls[0];
    // The first call is the database, then collectionId, then documentId, then the data payload
    const payload = updateCall[updateCall.length - 1] as { updates?: string };
    expect(payload.updates).toBeDefined();
    const parsed = JSON.parse(payload.updates!);
    expect(parsed[0]).toMatchObject({ amount: 500, status: "partially_paid" });
  });

  it("sanitizes non-finite amount and persists null", async () => {
    mockGetDocument
      .mockResolvedValueOnce({
        $id: "admin-1",
        name: "Admin",
        email: "admin@example.com",
        role: "admin",
        branchIds: [],
      })
      .mockResolvedValueOnce({
        $id: "lead-1",
        ownerId: "owner-1",
        assignedToId: "agent-1",
        branchId: "branch-9",
      });
    mockListDocuments.mockResolvedValueOnce({
      documents: [
        {
          $id: "payment-1",
          leadId: "lead-1",
          personalDetails: "{}",
          paymentPlan: JSON.stringify({
            percent: 20,
            months: 4,
            upfrontAmount: 1000,
          }),
          updates: "[]",
          status: "partially_paid",
          createdAt: "2026-06-01T00:00:00.000Z",
        },
      ],
    });
    mockUpdateDocument.mockResolvedValueOnce({
      $id: "payment-1",
      leadId: "lead-1",
      personalDetails: "{}",
      paymentPlan: JSON.stringify({
        percent: 20,
        months: 4,
        upfrontAmount: 1000,
      }),
      updates: "[]",
      status: "partially_paid",
      createdAt: "2026-06-01T00:00:00.000Z",
    });

    const { addClientPaymentUpdateAction } = await import(
      "@/app/actions/client-payments/record"
    );

    await addClientPaymentUpdateAction({
      actorId: "admin-1",
      leadId: "lead-1",
      status: "partially_paid",
      note: "Paid",
      amount: Number.NaN,
    });

    const updateCall = mockUpdateDocument.mock.calls[0];
    const payload = updateCall[updateCall.length - 1] as { updates?: string };
    const parsed = JSON.parse(payload.updates!);
    expect(parsed[0].amount).toBeNull();
  });

  it("recognizes legacy non-upfront closures and ignores unpaid plan amounts", async () => {
    mockGetDocument.mockResolvedValueOnce({ $id: "admin-1", role: "admin", branchIds: [] });
    const createdAt = "2026-12-15T15:00:00Z";
    mockListDocuments.mockResolvedValueOnce({ documents: [
      { $id: "legacy", leadId: "a", createdAt, paymentPlan: "{}", status: "fully_paid",
        updates: JSON.stringify([{ status: "fully_paid", amount: 100, sourceFollowupId: "f", createdAt },
          { status: "non_upfront", createdAt }]) },
      { $id: "unpaid", leadId: "b", createdAt, paymentPlan: '{"upfrontAmount":500}', status: "not_paid",
        updates: JSON.stringify([{ status: "not_paid", amount: 500, createdAt }]) },
    ] }).mockResolvedValueOnce({ documents: [] });
    const { listPaymentsReportAction } = await import("@/app/actions/client-payments/insights");
    const rows = await listPaymentsReportAction({ actorId: "admin-1" });
    expect(rows[0]).toMatchObject({ paymentType: "non_upfront", upfrontReceived: 0, totalPaid: 100 });
    expect(rows[1]).toMatchObject({ paymentType: "upfront", upfrontReceived: 0, totalPaid: null });
  });

  it("returns report rows with lastUpdate from listPaymentsReportAction", async () => {
    mockGetDocument.mockResolvedValueOnce({
      $id: "admin-1",
      name: "Admin",
      email: "admin@example.com",
      role: "admin",
      branchIds: [],
    });
    // First listDocuments call: client_payments
    mockListDocuments
      .mockResolvedValueOnce({
        documents: [
          {
            $id: "payment-1",
            leadId: "lead-1",
            personalDetails: "{}",
            paymentPlan: JSON.stringify({
              percent: 20,
              months: 4,
              upfrontAmount: 1000,
            }),
            updates: JSON.stringify([
              {
                id: "u1",
                status: "partially_paid",
                note: "Paid $500",
                actorId: "admin-1",
                actorName: "Admin",
                createdAt: "2026-06-10T00:00:00.000Z",
                amount: 500,
              },
            ]),
            status: "partially_paid",
            $createdAt: "2026-06-01T00:00:00.000Z",
          },
          {
            $id: "payment-2",
            leadId: "lead-2",
            personalDetails: "{}",
            paymentPlan: JSON.stringify({
              percent: 10,
              months: 2,
              upfrontAmount: 200,
            }),
            updates: "[]",
            status: "not_paid",
            $createdAt: "2026-06-02T00:00:00.000Z",
          },
        ],
      })
      // Second listDocuments call: leads
      .mockResolvedValueOnce({
        documents: [
          {
            $id: "lead-1",
            data: JSON.stringify({ company: "Acme" }),
            closedAt: "2026-06-05T00:00:00.000Z",
          },
          {
            $id: "lead-2",
            data: JSON.stringify({ firstName: "Bob", lastName: "Jones" }),
            closedAt: "2026-05-29T00:00:00.000Z",
          },
        ],
      });

    const { listPaymentsReportAction } = await import(
      "@/app/actions/client-payments/insights"
    );

    const rows = await listPaymentsReportAction({ actorId: "admin-1" });
    expect(rows).toHaveLength(2);

    const withUpdate = rows.find((r) => r.$id === "payment-1");
    expect(withUpdate).toBeDefined();
    expect(withUpdate!.company).toBe("Acme");
    expect(withUpdate!.lastUpdate).toMatchObject({
      id: "u1",
      amount: 500,
      note: "Paid $500",
      actorName: "Admin",
    });
    // `totalPaid` is the running sum of every update's `amount` — for this
    // record there's one update carrying 500, so the total is 500.
    expect(withUpdate!.totalPaid).toBe(500);
    expect(withUpdate!.paidUpdateCount).toBe(1);
    expect(withUpdate!.closedAt).toBe("2026-06-05T00:00:00.000Z");

    const withoutUpdate = rows.find((r) => r.$id === "payment-2");
    expect(withoutUpdate).toBeDefined();
    expect(withoutUpdate!.company).toBe("Bob Jones");
    expect(withoutUpdate!.lastUpdate).toBeNull();
    // No updates with amounts → totalPaid is null and count is 0.
    expect(withoutUpdate!.totalPaid).toBeNull();
    expect(withoutUpdate!.paidUpdateCount).toBe(0);
  });

  it("filters payment report rows by lead closedAt date range", async () => {
    mockGetDocument.mockResolvedValueOnce({
      $id: "admin-1",
      name: "Admin",
      email: "admin@example.com",
      role: "admin",
      branchIds: [],
    });

    mockListDocuments
      .mockResolvedValueOnce({
        documents: [
          {
            $id: "payment-1",
            leadId: "lead-1",
            personalDetails: "{}",
            paymentPlan: JSON.stringify({
              percent: 10,
              months: 2,
              upfrontAmount: 500,
            }),
            updates: "[]",
            status: "not_paid",
            $createdAt: "2026-06-10T00:00:00.000Z",
          },
          {
            $id: "payment-2",
            leadId: "lead-2",
            personalDetails: "{}",
            paymentPlan: JSON.stringify({
              percent: 10,
              months: 2,
              upfrontAmount: 300,
            }),
            updates: "[]",
            status: "not_paid",
            $createdAt: "2026-06-11T00:00:00.000Z",
          },
        ],
      })
      .mockResolvedValueOnce({
        documents: [
          {
            $id: "lead-1",
            data: JSON.stringify({ company: "Acme" }),
            closedAt: "2026-06-05T00:00:00.000Z",
          },
          {
            $id: "lead-2",
            data: JSON.stringify({ company: "Bravo" }),
            closedAt: "2026-05-31T00:00:00.000Z",
          },
        ],
      });

    const { listPaymentsReportAction } = await import(
      "@/app/actions/client-payments/insights"
    );

    const rows = await listPaymentsReportAction({
      actorId: "admin-1",
      dateFrom: "2026-06-01",
      dateTo: "2026-06-30",
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]?.leadId).toBe("lead-1");
  });

  it("rejects non-admin read roles from listPaymentsReportAction", async () => {
    mockGetDocument.mockResolvedValueOnce({
      $id: "agent-1",
      name: "Agent",
      email: "agent@example.com",
      role: "agent",
      branchIds: [],
    });

    const { listPaymentsReportAction } = await import(
      "@/app/actions/client-payments/insights"
    );

    await expect(listPaymentsReportAction({ actorId: "agent-1" })).rejects.toThrow(
      "Not authorized"
    );
    expect(mockListDocuments).not.toHaveBeenCalled();
  });
});
