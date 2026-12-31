export function focusField(node: HTMLInputElement | null): void {
  node?.focus();
  node?.select();
}
