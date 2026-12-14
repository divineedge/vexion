import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetTenantSettingsQueryKey, useUpdateTenantSettings } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";

type FeeType = "percent" | "flat";

/** Sits beside the credit-card switch. The fee stays off invoices and estimates until it is turned on. */
export function CardFeeSettings({ settings }: { settings?: { stripeEnabled?: boolean; cardFeeEnabled?: boolean; cardFeeType?: string | null; cardFeeAmount?: number | null } | null }) {
  const qc = useQueryClient();
  const updateSettings = useUpdateTenantSettings();
  const [enabled, setEnabled] = useState(false);
  const [type, setType] = useState<FeeType>("percent");
  const [amount, setAmount] = useState("");

  useEffect(() => {
    setEnabled(settings?.cardFeeEnabled === true);
    setType(settings?.cardFeeType === "flat" ? "flat" : "percent");
    setAmount(settings?.cardFeeAmount == null ? "" : String(settings.cardFeeAmount));
  }, [settings?.cardFeeEnabled, settings?.cardFeeType, settings?.cardFeeAmount]);

  function save(patch: { cardFeeEnabled?: boolean; cardFeeType?: FeeType; cardFeeAmount?: number }) {
    updateSettings.mutate({ data: patch }, {
      onSuccess: () => {
        qc.invalidateQueries({ queryKey: getGetTenantSettingsQueryKey() });
        toast.success("Card fee saved");
      },
      onError: (error: unknown) => {
        const message = (error as { data?: { error?: string } })?.data?.error;
        toast.error(message || "Could not save the card fee");
      },
    });
  }

  function saveAmount() {
    const parsed = amount.trim() === "" ? 0 : Number(amount);
    if (!Number.isFinite(parsed) || parsed < 0) {
      toast.error(type === "percent" ? "Enter a percent from 0 to 100" : "Enter a dollar amount of zero or more");
      return;
    }
    if (type === "percent" && parsed > 100) {
      toast.error("A percent card fee cannot be more than 100");
      return;
    }
    save({ cardFeeEnabled: enabled, cardFeeType: type, cardFeeAmount: Math.round(parsed * 100) / 100 });
  }

  return (
    <div className="space-y-3 border-t pt-4" data-testid="card-fee-settings">
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm font-medium">Card fee on invoices and estimates</p>
          <p className="text-xs text-muted-foreground">
            Add a percent or a flat amount when a customer pays an invoice or estimate by card. It stays off those documents until you turn it on and set the amount. Bank payments are not charged this fee.
          </p>
        </div>
        <Switch
          data-testid="switch-card-fee"
          title={enabled ? "Card fee is on — click to hide it from invoices and estimates" : "Turn on a card fee for invoices and estimates"}
          checked={enabled}
          onCheckedChange={next => {
            setEnabled(next);
            save({ cardFeeEnabled: next });
          }}
        />
      </div>
      {enabled && (
        <div className="grid grid-cols-1 sm:grid-cols-[160px_1fr_auto] gap-2 items-end">
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground" htmlFor="card-fee-type">Fee type</label>
            <select
              id="card-fee-type"
              data-testid="select-card-fee-type"
              className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm"
              value={type}
              onChange={event => setType(event.target.value === "flat" ? "flat" : "percent")}
            >
              <option value="percent">Percent (%)</option>
              <option value="flat">Flat ($)</option>
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground" htmlFor="card-fee-amount">{type === "flat" ? "Amount ($)" : "Rate (%)"}</label>
            <Input
              id="card-fee-amount"
              data-testid="input-card-fee-amount"
              type="number"
              min={0}
              max={type === "percent" ? 100 : undefined}
              step={0.01}
              value={amount}
              onChange={event => setAmount(event.target.value)}
            />
          </div>
          <Button type="button" variant="outline" onClick={saveAmount} disabled={updateSettings.isPending} data-testid="button-save-card-fee">
            Save fee
          </Button>
        </div>
      )}
      {enabled && settings?.stripeEnabled !== true && (
        <p className="text-xs text-muted-foreground">Credit cards are off, so this fee is not added yet.</p>
      )}
    </div>
  );
}
