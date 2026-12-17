// Short notices at the top right (old panel toasts): 5 seconds each, also read out by a polite live region (Toast.svelte).
import { writable } from 'svelte/store';

export type ToastKind = 'ok' | 'err' | 'info';
export interface ToastItem {
  id: number;
  text: string;
  kind: ToastKind;
}

export const TOAST_MS = 5000;
export const toasts = writable<ToastItem[]>([]);
let next = 1;

export function dismiss(id: number): void {
  toasts.update((l) => l.filter((t) => t.id !== id));
}

export function toast(text: string, kind: ToastKind = 'ok'): void {
  const id = next++;
  toasts.update((l) => [...l.slice(-3), { id, text, kind }]);
  setTimeout(() => dismiss(id), TOAST_MS);
}
