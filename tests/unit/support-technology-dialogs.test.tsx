import { selectCrmOption } from '@/tests/helpers/custom-controls';
import { useState } from "react";
import { useDisplayTimeZone } from "@/lib/hooks/use-display-time-zone";
import { DISPLAY_TIME_ZONE_STORAGE_KEY, saveDisplayTimeZone } from "@/lib/utils/display-time-zone";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MockDialog } from "@/components/mock/mock-dialog";
import { AssessmentDialog } from "@/components/assessment-support/assessment-dialog";
import { InterviewDialog } from "@/components/interview-support/interview-dialog";
import { INITIAL_FORM_DATA as mockData } from "@/components/mock/mock-types";
import { INITIAL_FORM_DATA as assessmentData } from "@/components/assessment-support/assessment-types";
import { INITIAL_FORM_DATA as interviewData } from "@/components/interview-support/interview-types";

const dialogs = [
  { name: "Mock Interview", Component: MockDialog, initial: mockData, field: "role" },
  { name: "Assessment Support", Component: AssessmentDialog, initial: assessmentData, field: "technology" },
  { name: "Interview Support", Component: InterviewDialog, initial: interviewData, field: "technology" },
];

describe.each(dialogs)("$name technology selection", ({ Component, initial, field }) => {
  function Harness({ onSend }: { onSend: (value: string) => void }) {
    const timeZone = useDisplayTimeZone();
    const [data, setData] = useState({ ...mockData, ...assessmentData, ...interviewData, ...initial });
    return (
      <Component
        isModalOpen
        setIsModalOpen={jest.fn()}
        formData={data}
        setFormData={setData}
        fileInputKey={0}
        resumeInputKey={0}
        additionalInputKey={0}
        handleFileChange={jest.fn()}
        sendEmail={() => onSend(data[field as "role" | "technology"])}
        isSending={false}
        timeZone={timeZone}
      />
    );
  }

  it("follows the saved time zone and updates when Settings changes", () => {
    saveDisplayTimeZone("Asia/Kolkata");
    render(<Harness onSend={jest.fn()} />);
    expect(screen.getAllByText(/24-hour, Asia\/Kolkata/).length).toBeGreaterThan(0);
    act(() => saveDisplayTimeZone("UTC"));
    expect(screen.getAllByText(/24-hour, UTC/).length).toBeGreaterThan(0);
    localStorage.removeItem(DISPLAY_TIME_ZONE_STORAGE_KEY);
  });

  it("offers the requested choices and sends the selected technology", async () => {
    const user = userEvent.setup();
    const onSend = jest.fn();
    render(<Harness onSend={onSend} />);
    const select = screen.getByRole("combobox", { name: "Technology" });
    await user.click(select);
    expect(screen.getAllByRole("option").map(option => option.textContent?.trim()))
      .toEqual(["Select technology", "Data Analyst", "Software Developer", "DevOPs", "AIML", "Other"]);
    await user.keyboard("{Escape}");
    const send = screen.getByRole("button", { name: /^(Send (Assessment )?Request|Create Mock)$/ });
    expect(send).toBeDisabled();

    for (const technology of ["Data Analyst", "Software Developer", "DevOPs", "AIML"]) {
      await selectCrmOption(select, technology);
      await user.click(send);
      expect(onSend).toHaveBeenLastCalledWith(technology);
    }
    expect(screen.queryByRole("textbox", { name: "Other technologies" })).not.toBeInTheDocument();
  });

  it("accepts three custom entries, blocks a fourth and clears Other when switching", async () => {
    const user = userEvent.setup();
    const onSend = jest.fn();
    render(<Harness onSend={onSend} />);
    const select = screen.getByRole("combobox", { name: "Technology" });
    const send = screen.getByRole("button", { name: /^(Send (Assessment )?Request|Create Mock)$/ });
    await selectCrmOption(select, "Other");
    const input = screen.getByRole("textbox", { name: "Other technologies" });
    expect(send).toBeDisabled();

    fireEvent.change(input, { target: { value: "Java, Python, React" } });
    await user.click(send);
    expect(onSend).toHaveBeenLastCalledWith("Java, Python, React");
    onSend.mockClear();

    fireEvent.change(input, { target: { value: "Java, Python, React, SQL" } });
    expect(screen.getByRole("alert")).toHaveTextContent("up to 3");
    await user.click(send);
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "Java,,React" } });
    expect(send).toBeDisabled();
    fireEvent.change(input, { target: { value: "Java, Python" } });
    expect(send).toBeEnabled();

    await selectCrmOption(select, "AIML");
    expect(screen.queryByRole("textbox", { name: "Other technologies" })).not.toBeInTheDocument();
    await user.click(send);
    expect(onSend).toHaveBeenLastCalledWith("AIML");
    await selectCrmOption(select, "Other");
    expect(screen.getByRole("textbox", { name: "Other technologies" })).toHaveValue("");
    expect(send).toBeDisabled();
  });
});
