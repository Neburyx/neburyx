/** What the audit trail promises. Each has a row in the register of the README: proved, or pending with what is missing. */
export const CLAIMS: readonly string[] = [
  '`verify-audit` reports an altered event',
  '`verify-audit` reports a deleted event',
  '`verify-audit` reports an inserted event',
  '`verify-audit` reports a broken seal chain',
  '`verify-audit` says what it did not check',
  'A late insert into a sealed window fails closed',
  'A read whose event the database refuses releases nothing',
  'The application login cannot update, delete or truncate the trail',
  'A month past its retention is removed only as recorded',
  'Pattern history past its retention is removed only as recorded',
  'A privileged action whose event is refused changes nothing',
  'A view event that cannot be stored fails no action',
  'Every route and command writes the events its rule says',
  'No stored event holds a value, query text or an address',
];
