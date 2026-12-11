/** Office pickers show leads and customers together. The label says which is which. */
export function personPickerLabel(person: { id?: number; name?: string | null; recordKind?: string | null }) {
  const name = person.name?.trim() || (person.id != null ? `Person #${person.id}` : 'Unnamed');
  return person.recordKind === 'lead' ? `${name} (Lead)` : name;
}
