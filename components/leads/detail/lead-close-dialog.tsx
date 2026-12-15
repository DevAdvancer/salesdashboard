"use client";

import { PaymentTypeSelect } from "@/components/client/payment-type-select";
import { CrmSelect } from '@/components/ui/crm-select';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';

import type { Dispatch, SetStateAction } from "react";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { Branch, FormField, LeadData } from "@/lib/types";
import {
  isBackoutStatus,
  isLinkedinRequestLead,
} from "./lead-detail-utils";

interface LeadCloseDialogProps {
  closeBranches: Branch[];
  closingBranchId: string;
  setClosingBranchId: Dispatch<SetStateAction<string>>;
  requiresBranchChoice: boolean;
  branchOptionsReady?: boolean;
  branchError?: string;
  leadData: LeadData;
  leadId: string;
  userId: string;
  userName: string;
  userRole: string;
  userDepartment: string;
  closeStep: number;
  setCloseStep: Dispatch<SetStateAction<number>>;
  closeStatus: string;
  setCloseStatus: Dispatch<SetStateAction<string>>;
  initialPaymentStatus: string;
  setInitialPaymentStatus: Dispatch<SetStateAction<string>>;
  closureFields: FormField[];
  paymentPlanFields: FormField[];
  closureValues: Record<string, unknown>;
  setClosureValues: Dispatch<SetStateAction<Record<string, unknown>>>;
  paymentPlanValues: Record<string, unknown>;
  setPaymentPlanValues: Dispatch<SetStateAction<Record<string, unknown>>>;
  isSaving: boolean;
  isCloseRequiredFieldsMissingFlag: boolean;
  missingCloseRequiredFields: string[];
  onClose: () => void;
  onConfirmClose: () => void;
  renderCloseField: (
    field: FormField,
    values: Record<string, unknown>,
    setValues: Dispatch<SetStateAction<Record<string, unknown>>>,
  ) => React.ReactNode;
}

export function LeadCloseDialog({
  closeBranches, closingBranchId, setClosingBranchId, requiresBranchChoice,
  branchOptionsReady = true, branchError,
  leadData,
  closeStep,
  setCloseStep,
  closeStatus,
  setCloseStatus,
  initialPaymentStatus,
  setInitialPaymentStatus,
  closureFields,
  paymentPlanFields,
  closureValues,
  setClosureValues,
  paymentPlanValues,
  setPaymentPlanValues,
  isSaving,
  isCloseRequiredFieldsMissingFlag,
  missingCloseRequiredFields,
  onClose,
  onConfirmClose,
  renderCloseField,
}: LeadCloseDialogProps) {
  return (
    <Dialog open onOpenChange={open => { if (!open && !isSaving) onClose(); }}>
    <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto p-0" onPointerDownOutside={event => { if (isSaving) event.preventDefault(); }} onEscapeKeyDown={event => { if (isSaving) event.preventDefault(); }}>
      <Card className="w-full border-0">
        <CardHeader>
          <DialogTitle className="flex items-center justify-between gap-3 pr-6">
            <span>Close Lead</span>
            <span className="text-sm text-muted-foreground">
              Step {closeStep} of 3
            </span>
          </DialogTitle>
          <DialogDescription>Review the closure, reporting branch and payment details.</DialogDescription>
        </CardHeader>
        <CardContent>
          {leadData.paymentCycleId && (
            <p className="mb-4 text-sm text-muted-foreground">
              Closing this reopened lead adds a new payment record to Payment History. Earlier payments are preserved.
            </p>
          )}
          {closeStep === 1 && (
            <div className="space-y-4">
              <div>
                <p className="text-sm text-muted-foreground">
                  Personal Details
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {closureFields
                  .filter((field) => field.visible)
                  .map((field) => (
                    <div key={field.id} className="space-y-2">
                      <Label htmlFor={field.key}>
                        {field.label}
                        {field.required && (
                          <span className="text-red-500 ml-1">*</span>
                        )}
                      </Label>
                      {renderCloseField(
                        field,
                        closureValues,
                        setClosureValues,
                      )}
                    </div>
                  ))}
              </div>
            </div>
          )}

          {closeStep === 2 && (
            <div className="space-y-4">
              <div>
                <p className="text-sm text-muted-foreground">
                  Payment Plan
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <PaymentTypeSelect value={paymentPlanValues.paymentType} disabled={isSaving}
                onChange={type => setPaymentPlanValues(prev => ({ ...prev, paymentType: type, ...(type === "non_upfront" ? { upfrontAmount: "0" } : {}) }))} />
              {paymentPlanFields
                  .filter((field) => {
                    if (!field.visible) return false;
                    if (field.key === "upfrontAmount" && paymentPlanValues.paymentType === "non_upfront") return false;
                    if (field.key === "paymentMonths" && paymentPlanValues.paymentPercent === "H1B Agreement") {
                      return false;
                    }
                    return true;
                  })
                  .map((field) => (
                    <div key={field.id} className="space-y-2">
                      <Label htmlFor={field.key}>
                        {field.key === "upfrontAmount" && paymentPlanValues.paymentType === "registration" ? "Registration amount" : field.label}
                        {field.required && (
                          <span className="text-red-500 ml-1">*</span>
                        )}
                      </Label>
                      {renderCloseField(
                        field,
                        paymentPlanValues,
                        setPaymentPlanValues,
                      )}
                    </div>
                  ))}
              </div>
            </div>
          )}

          {closeStep === 3 && (
            <div className="space-y-4">
              {!branchOptionsReady && <p role={branchError ? 'alert' : 'status'} className="text-sm text-muted-foreground">{branchError || 'Loading the lead owner’s branches…'}</p>}
              {branchOptionsReady && requiresBranchChoice && <div className="space-y-2">
                <Label htmlFor="closing-branch">Reporting branch{requiresBranchChoice ? ' *' : ''}</Label>
                <CrmSelect id="closing-branch" value={closingBranchId} onChange={event => setClosingBranchId(event.target.value)} disabled={isSaving} required={requiresBranchChoice}>
                  <option value="">Choose the branch to credit</option>
                  {closeBranches.map(branch => <option key={branch.$id} value={branch.$id}>{branch.name}</option>)}
                </CrmSelect>
                <p className="text-xs text-muted-foreground">This branch receives the lead and payment attribution for this closure.</p>
              </div>}
              <div>
                <p className="text-sm text-muted-foreground">
                  Final Status & Confirmation
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="closeStatus">Final Status</Label>
                  <CrmSelect
                    id="closeStatus"
                    className="flex h-10 w-full rounded-md border border-input bg-background pl-3 pr-8 py-2 text-sm text-foreground ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                    value={closeStatus}
                    onChange={(e) => setCloseStatus(e.target.value)}>
                    {isLinkedinRequestLead(leadData) ? (
                      <>
                        <option value="Signed/Closure">
                          Signed/Closure
                        </option>
                      </>
                    ) : (
                      <>
                        <option value="Won">Won</option>
                        <option value="Lost">Lost</option>
                        <option value="Rejected">Rejected</option>
                      </>
                    )}
                  </CrmSelect>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="initialPaymentStatus">
                    Initial Payment Status
                  </Label>
                  <CrmSelect
                    id="initialPaymentStatus"
                    disabled={paymentPlanValues.paymentType === "registration" || paymentPlanValues.paymentType === "non_upfront"}
                    className="flex h-10 w-full rounded-md border border-input bg-background pl-3 pr-8 py-2 text-sm text-foreground ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                    value={
                      paymentPlanValues.paymentType === "registration" ? "fully_paid" :
                      paymentPlanValues.paymentType === "non_upfront" ? "non_upfront" :
                      initialPaymentStatus ||
                      (Number(paymentPlanValues.upfrontAmount) > 0
                        ? "partially_paid"
                        : "not_paid")
                    }
                    onChange={(e) =>
                      setInitialPaymentStatus(e.target.value)
                    }>
                    {paymentPlanValues.paymentType === "non_upfront" && <option value="non_upfront">Non-Upfront</option>}
                    <option value="not_paid">Not Paid</option>
                    <option value="partially_paid">Partially Paid</option>
                    <option value="fully_paid">Fully Paid</option>
                  </CrmSelect>
                </div>
              </div>
            </div>
          )}

          <div className="mt-6 flex flex-col-reverse sm:flex-row justify-between gap-2">
            <Button
              variant="outline"
              onClick={onClose}
              disabled={isSaving}
              className="w-full sm:w-auto">
              Cancel
            </Button>
            <div className="flex flex-col-reverse sm:flex-row gap-2">
              {closeStep > 1 && (
                <Button
                  variant="outline"
                  onClick={() => setCloseStep((s) => Math.max(1, s - 1))}
                  disabled={isSaving}
                  className="w-full sm:w-auto">
                  Back
                </Button>
              )}
              {closeStep < 3 ? (
                <Button
                  onClick={() => setCloseStep((s) => Math.min(3, s + 1))}
                  className="w-full sm:w-auto">
                  Next
                </Button>
              ) : (
                <Button
                  onClick={onConfirmClose}
                  disabled={
                    isSaving ||
                    !branchOptionsReady ||
                    (requiresBranchChoice && !closingBranchId) ||
                    (!isBackoutStatus(closeStatus) &&
                      isCloseRequiredFieldsMissingFlag)
                  }
                  title={
                    !isBackoutStatus(closeStatus) &&
                    isCloseRequiredFieldsMissingFlag
                      ? `Fill ${missingCloseRequiredFields.join(
                          ", ",
                        )} in the lead form before closing. N/A, blank, or whitespace is not accepted.`
                      : undefined
                  }
                  variant="destructive"
                  className="w-full sm:w-auto">
                  {isSaving ? "Closing..." : "Close Lead"}
                </Button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>
    </DialogContent></Dialog>
  );
}
