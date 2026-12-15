import { CrmSelect } from '@/components/ui/crm-select';

export function PaymentTypeSelect({ value, onChange, disabled }: {
  value: unknown;
  onChange: (type: string) => void;
  disabled: boolean;
}) {
  return (
    <div className="space-y-2">
      <label htmlFor="paymentType" className="text-sm font-medium">Payment type</label>
      <CrmSelect id="paymentType" disabled={disabled} value={String(value || 'upfront')}
        onChange={event => onChange(event.target.value)}>
        <option value="upfront">Upfront</option>
        <option value="non_upfront">Non-Upfront</option>
        <option value="registration">Registration</option>
      </CrmSelect>
      {value === 'registration' && (
        <p className="text-xs text-muted-foreground">Fully Paid</p>
      )}
    </div>
  );
}
