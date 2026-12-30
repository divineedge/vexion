export type ChemicalLabelFields = {
  epaRegNumber: string | null;
  activeIngredients: string | null;
  labelSdsUrl: string | null;
};

function readLabelText(
  input: Record<string, unknown>,
  key: keyof ChemicalLabelFields,
  existing: string | null | undefined,
  max: number,
): { ok: true; value: string | null } | { ok: false; status: number; error: string } {
  if (!Object.prototype.hasOwnProperty.call(input, key)) return { ok: true, value: existing ?? null };
  const raw = input[key];
  if (raw === null || raw === "") return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, status: 400, error: `${key} must be text` };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > max) return { ok: false, status: 400, error: `${key} is too long` };
  return { ok: true, value: trimmed };
}

/** Read EPA, ingredient, and label/SDS URL fields staff already store on a chemical product. */
export function readChemicalLabelFields(
  input: Record<string, unknown>,
  existing?: Partial<ChemicalLabelFields>,
): { ok: true; fields: ChemicalLabelFields } | { ok: false; status: number; error: string } {
  const epaRegNumber = readLabelText(input, "epaRegNumber", existing?.epaRegNumber, 80);
  if (!epaRegNumber.ok) return epaRegNumber;
  const activeIngredients = readLabelText(input, "activeIngredients", existing?.activeIngredients, 2000);
  if (!activeIngredients.ok) return activeIngredients;
  const labelSdsUrl = readLabelText(input, "labelSdsUrl", existing?.labelSdsUrl, 2000);
  if (!labelSdsUrl.ok) return labelSdsUrl;
  return {
    ok: true,
    fields: {
      epaRegNumber: epaRegNumber.value,
      activeIngredients: activeIngredients.value,
      labelSdsUrl: labelSdsUrl.value,
    },
  };
}
