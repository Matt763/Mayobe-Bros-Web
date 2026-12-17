import { tick } from 'svelte';

/** After the errors are drawn, moves focus to the field of the first one (in `order`). */
export async function focusFirstError(errors: Record<string, string>, order: string[], idOf: (key: string) => string): Promise<void> {
  const first = order.find((k) => errors[k]) ?? Object.keys(errors)[0];
  if (!first) return;
  await tick();
  document.getElementById(idOf(first))?.focus();
}

/** The aria-describedby value for a field: its hint and its error, when present. */
export function describedBy(...ids: (string | false | null | undefined)[]): string | undefined {
  const v = ids.filter(Boolean).join(' ');
  return v || undefined;
}
