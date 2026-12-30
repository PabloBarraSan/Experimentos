// Abre la app compilada en el Chrome del ordenador, sin ventana, y comprueba que ninguna pantalla sale en blanco ni da errores:
// con red normal, con el primer intento de cada modelo 3D cortado y sin red tras la primera visita. Uso: npm run flujo
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const VIEWS = ['', 'workouts', 'prepare', 'expedition', 'training', 'history', 'settings', 'diagnostics', 'probe', 'cyclist', 'ride', 'game'];
const WITH_CANVAS = new Set(['cyclist', 'ride', 'game']);
const server = await preview({ preview: { port: 0 }, logLevel: 'error' });
const url = server.resolvedUrls.local[0];
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-gpu', '--ignore-gpu-blocklist'] });
const failures = [];

async function visit(context, view, label, { allowNetworkErrors = false } = {}) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && !(allowNetworkErrors && /ERR_|fetch|Error (ciclista|moneda|barrera|farola)/.test(message.text()))) errors.push(message.text());
  });
  await page.goto(`${url}#/${view}`);
  const painted = await page.waitForFunction(
    (canvas) => (canvas ? document.querySelector('canvas') : document.querySelector('#app')?.innerText.trim().length > 50),
    WITH_CANVAS.has(view), { timeout: 10000 },
  ).then(() => true, () => false);
  await page.waitForTimeout(400);
  if (!painted) errors.unshift('pantalla en blanco');
  console.log(`${errors.length ? 'MAL ' : 'bien'} ${label} · ${view || 'inicio'}${errors.length ? ` · ${errors[0].slice(0, 160)}` : ''}`);
  if (errors.length) failures.push(`${label} ${view}`);
  await page.close();
}

// Tres pantallas a la vez: más, en un ordenador justo de memoria, falsean los tiempos de espera.
async function visitAll(context, views, label, options) {
  const queue = [...views];
  await Promise.all(Array.from({ length: 3 }, async () => { while (queue.length) await visit(context, queue.shift(), label, options); }));
}

const normal = await browser.newContext();
await visit(normal, '', 'normal'); // La primera instala el service worker.
await visitAll(normal, VIEWS.slice(1), 'normal');

const flaky = await browser.newContext({ serviceWorkers: 'allow' });
const cut = new Set();
await flaky.route(/\.glb/, (route) => {
  if (cut.has(route.request().url())) return route.continue();
  cut.add(route.request().url());
  return route.abort('connectionreset');
});
await visitAll(flaky, ['cyclist', 'ride', 'game', 'workouts'], 'modelos cortados', { allowNetworkErrors: true });

await normal.setOffline(true);
await visitAll(normal, VIEWS, 'sin red', { allowNetworkErrors: true });

await browser.close();
await new Promise((resolve) => server.httpServer.close(resolve));
console.log(failures.length ? `${failures.length} fallos` : 'Todo bien');
process.exit(failures.length ? 1 : 0);
