import { formatPostalAddress } from "./customerDuplicate";
import { listedProfileProperties, type CountableProperty } from "./listedProperties";

export type CustomerDefaultAddress = {
  physicalAddress?: string | null;
  physicalCity?: string | null;
  physicalState?: string | null;
  physicalZip?: string | null;
};

/**
 * Address shown on the customer list.
 * One property on the active profile uses that property.
 * More than one uses the customer's default service address only.
 * Archived properties, including a property archived after a sale, are off the active profile and are not used.
 */
export function customerListAddress(
  rows: readonly CountableProperty[],
  defaults: CustomerDefaultAddress,
  customerId?: number,
): string | null {
  const listed = listedProfileProperties(rows, customerId);
  if (listed.length === 1) {
    return formatPostalAddress({
      address: listed[0].address,
      city: listed[0].city,
      state: listed[0].state,
      zip: listed[0].zip,
    });
  }
  if (listed.length > 1) {
    return formatPostalAddress({
      address: defaults.physicalAddress,
      city: defaults.physicalCity,
      state: defaults.physicalState,
      zip: defaults.physicalZip,
    });
  }
  return null;
}
