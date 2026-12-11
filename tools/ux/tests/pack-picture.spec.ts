import { checkPng, keepAcceptedPngChunks } from '@neburyx/contracts';
import { expect, test } from '@playwright/test';

test('a PNG the browser encodes from a canvas is accepted by the pack check once the chunks the server does not take are left out', async ({ page }) => {
  await page.goto('/banking-demo/entity/customer/pii-1');
  const base64 = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 200;
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('no canvas');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, 320, 200);
    context.fillStyle = '#2a6fdb';
    context.beginPath();
    context.arc(120, 100, 40, 0, Math.PI * 2);
    context.fill();
    context.fillText('a node', 100, 160);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (blob === null) throw new Error('no picture');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = '';
    for (const byte of bytes) text += String.fromCharCode(byte);
    return btoa(text);
  });
  const raw = new Uint8Array(Buffer.from(base64, 'base64'));
  const kept = keepAcceptedPngChunks(raw);
  expect(kept).toBeDefined();
  expect(checkPng(kept ?? new Uint8Array())).toEqual({ ok: true, width: 320, height: 200 });
});
