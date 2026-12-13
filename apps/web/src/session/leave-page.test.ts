import { describe, expect, it, vi } from 'vitest';
import { leavePage, type LeavingPage } from './leave-page.js';

function page() {
  const order: string[] = [];
  let shown: ((event: Event) => void) | undefined;
  const fake: LeavingPage = {
    location: { replace: (url) => void order.push(`replace ${url}`), reload: vi.fn() },
    document: { body: { hidden: false } },
    sessionStorage: { clear: () => void order.push('session cleared') },
    localStorage: {
      clear: () => {
        throw new Error('refused');
      },
    },
    addEventListener: (_type, listener) => {
      shown = listener;
    },
  };
  return { fake, order, show: (persisted: boolean) => shown?.(Object.assign(new Event('pageshow'), { persisted })) };
}

describe('leaving the page at the end of a session', () => {
  it('stops the draft first, clears storage, hides the page and loads afresh without the old entry', () => {
    const { fake, order } = page();
    leavePage('/signin', { dispose: () => void order.push('draft stopped') }, fake);
    expect(order).toEqual(['draft stopped', 'session cleared', 'replace /signin']);
    expect(fake.document.body.hidden).toBe(true);
  });

  it('loads again a page the browser brings back as it was left, and no other', () => {
    const { fake, show } = page();
    leavePage('/signin', { dispose: () => undefined }, fake);
    show(false);
    expect(fake.location.reload).not.toHaveBeenCalled();
    show(true);
    expect(fake.location.reload).toHaveBeenCalledTimes(1);
  });
});
