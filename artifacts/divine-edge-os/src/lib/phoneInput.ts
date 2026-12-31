import { formatPhoneInput } from '@workspace/phone-format';

export function phoneInputValue(value: string): string {
  return formatPhoneInput(value);
}
