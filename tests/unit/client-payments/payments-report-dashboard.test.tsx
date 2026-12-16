import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PaymentsReportDashboard } from "@/components/payments/payments-report-dashboard";
import { listPaymentsReport } from "@/lib/services/client-payment-service";
import { selectCrmOption } from "@/tests/helpers/custom-controls";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/lib/services/client-payment-service", () => ({ listPaymentsReport: jest.fn() }));

test("payment type filters the rows, summary, sidebar and status mix together", async () => {
  const base = { createdAt: "2026-12-15T15:00:00Z", upfrontReceived: 0, registrationReceived: 0,
    status: "fully_paid", leadAmount: 199, totalPaid: 199, agentId: "a", agentName: "Alice" };
  (listPaymentsReport as jest.Mock).mockResolvedValue([
    { ...base, $id: "1", paymentType: "registration", company: "Vizva", registrationReceived: 199 },
    { ...base, $id: "2", paymentType: "upfront", company: "Acme", leadAmount: 850,
      status: "partially_paid", upfrontReceived: 500, totalPaid: 600 },
    { ...base, $id: "3", paymentType: "non_upfront", company: "Bravo", status: "non_upfront",
      leadAmount: 300, totalPaid: null },
  ]);
  render(<PaymentsReportDashboard user={{ $id: "admin" } as any} />);
  const table = within(screen.getByRole("table"));
  await table.findByText("Vizva");
  const sidebar = within(screen.getByLabelText("Payments report sidebar"));
  const type = screen.getByLabelText("Payment type");
  expect(sidebar.getByText("$1,349")).toBeInTheDocument();
  expect(sidebar.getByText("$199")).toBeInTheDocument();
  expect(screen.getByText("$550")).toBeInTheDocument();
  await selectCrmOption(type, "registration");
  expect(table.getByText("Registration", { selector: "td" })).toBeInTheDocument();
  expect(table.queryByText("Acme")).toBeNull();
  expect(sidebar.getAllByText("$199")).toHaveLength(2);
  expect(sidebar.getByText("$0")).toBeInTheDocument();
  expect(sidebar.getByLabelText("Fully Paid percentage")).toHaveAttribute("aria-valuenow", "100");
  await userEvent.click(screen.getByRole("button", { name: "Partially Paid" }));
  expect(table.getByText(/No records for/)).toBeInTheDocument();
  expect(sidebar.getAllByText("$0")).toHaveLength(3);
  await selectCrmOption(type, "upfront");
  expect(sidebar.getByText("$500")).toBeInTheDocument();
  expect(screen.getByText("$250")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "All" }));
  await selectCrmOption(type, "non_upfront");
  expect(table.getByText("Bravo")).toBeInTheDocument();
  expect(sidebar.getByText("$300")).toBeInTheDocument();
  expect(listPaymentsReport).toHaveBeenCalledTimes(1);
});
