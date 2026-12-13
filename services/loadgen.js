'use strict';
// Steady synthetic traffic so the dashboards always have something to show: ~5 product reads and ~2 checkouts per second.
const TARGET = process.env.TARGET_URL ?? 'http://localhost:3000';
const products = ['p-100', 'p-200', 'p-300'];

async function hit(path, init) {
  try {
    await fetch(`${TARGET}${path}`, { ...init, signal: AbortSignal.timeout(5_000) });
  } catch {
    // The service may be down on purpose (chaos); keep going.
  }
}

setInterval(() => hit('/products'), 200);
setInterval(
  () =>
    hit('/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId: products[Math.floor(Math.random() * products.length)] }),
    }),
  500,
);
console.log(`loadgen sending traffic to ${TARGET}`);
