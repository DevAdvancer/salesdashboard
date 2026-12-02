import { Query, type Databases } from "node-appwrite";
import { COLLECTIONS, DATABASE_ID } from "@/lib/constants/appwrite";
import { listAllDocuments } from "@/lib/server/appwrite-pagination";

interface ClosedLead {
  $id: string;
  ownerId: string;
  assignedToId?: string | null;
}

export async function countTargetReportClosures(
  databases: Databases,
  from: string,
  to: string,
  readableUserIds: ReadonlySet<string>,
): Promise<Record<string, number>> {
  if (!readableUserIds.size) return {};

  const leads = await listAllDocuments<ClosedLead>({
    databases,
    databaseId: DATABASE_ID,
    collectionId: COLLECTIONS.LEADS,
    queries: [
      Query.equal("isClosed", true),
      Query.or([
        Query.between("closedAt", from, to),
        Query.and([Query.isNull("closedAt"), Query.between("$updatedAt", from, to)]),
      ]),
      Query.select(["$id", "assignedToId", "ownerId"]),
      Query.orderAsc("$id"),
    ],
    pageLimit: 200,
    requireComplete: true,
  });

  const counts: Record<string, number> = Object.create(null);
  for (const lead of leads) {
    // Match the weekly stats attribution for currently closed leads.
    const userId = lead.assignedToId || lead.ownerId;
    if (readableUserIds.has(userId)) counts[userId] = (counts[userId] ?? 0) + 1;
  }
  return counts;
}
