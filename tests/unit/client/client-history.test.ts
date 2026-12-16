import { isClientExcludedStatus, isVisibleClientLead, leadDetailRedirect } from "@/lib/utils/client-history";

describe("detail navigation", () => {
  it.each([
    [true, "Backed Out", "leads"],
    [true, "Backout", "leads"],
    [true, "Backed-out", "leads"],
    [true, "Not Interested", "leads"],
    [false, "Reopened", "leads"],
    [false, "Interested", "leads"],
    [true, "Signed/Closure", "client"],
    [true, "Won", "client"],
  ] as const)("settles in one step for closed=%s status=%s", (isClosed, status, destination) => {
    const lead = { $id: "example", isClosed, status };
    const other = destination === "client" ? "leads" : "client";
    expect(leadDetailRedirect(other, lead)).toBe(`/${destination}/example`);
    expect(leadDetailRedirect(destination, lead)).toBeNull();
  });
});

describe("client history status helpers", () => {
  it("excludes Backed Out variants", () => {
    expect(isClientExcludedStatus("Backed Out")).toBe(true);
    expect(isClientExcludedStatus("backout")).toBe(true);
    expect(isClientExcludedStatus("Back out")).toBe(true);
  });

  it("excludes Not Interested variants", () => {
    expect(isClientExcludedStatus("Not Interested")).toBe(true);
    expect(isClientExcludedStatus("Not-Interested")).toBe(true);
    expect(isClientExcludedStatus("not interested")).toBe(true);
  });

  it("keeps other closed client statuses visible", () => {
    expect(
      isVisibleClientLead({ isClosed: true, status: "Signed/Closure" } as any),
    ).toBe(true);
    expect(
      isVisibleClientLead({ isClosed: true, status: "Won" } as any),
    ).toBe(true);
  });

  it("never shows non-closed leads on the client page", () => {
    expect(
      isVisibleClientLead({ isClosed: false, status: "Signed/Closure" } as any),
    ).toBe(false);
  });
});
