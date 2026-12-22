import type { Locator, Page } from 'playwright-core';

export type ToastKind =
  | 'success'
  | 'error'
  | 'info'
  | 'warning'
  | 'offline'
  | 'signed-out';

// Each kind shows its own lucide icon. The four status kinds also set data-type.
const icons: Record<ToastKind, string> = {
  success: 'lucide-circle-check',
  error: 'lucide-circle-alert',
  info: 'lucide-info',
  warning: 'lucide-triangle-alert',
  offline: 'lucide-wifi-off',
  'signed-out': 'lucide-log-in',
};

/** The region sonner draws toasts in. It sits outside main and outside dialogs. */
export function toastRegion(page: Page) {
  return page.getByRole('region', { name: /^Notifications/ });
}

/** Toasts that are showing, optionally only those that contain the text. */
export function toasts(page: Page, text?: string | RegExp): Locator {
  const shown = toastRegion(page).locator(
    'li[data-sonner-toast]:not([data-removed="true"])',
  );
  return text === undefined ? shown : shown.filter({ hasText: text });
}

/** Waits for one toast with this text and, when a kind is given, its icon and type. */
export async function waitForToast(
  page: Page,
  text: string | RegExp,
  kind?: ToastKind,
) {
  const toast = toasts(page, text);
  await toast.first().waitFor();
  if (kind) {
    await toast.first().locator(`svg.${icons[kind]}`).waitFor();
    if (kind !== 'offline' && kind !== 'signed-out') {
      const type = await toast.first().getAttribute('data-type');
      if (type !== kind) {
        throw new Error(`Expected a ${kind} toast but found ${type}.`);
      }
    }
  }
  return toast.first();
}
