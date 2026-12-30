// Abre la app compilada en el Chrome del ordenador, sin ventana, y comprueba que ninguna pantalla sale en blanco ni da errores:
// con red normal, con el primer intento de cada modelo 3D cortado y sin red tras la primera visita. Uso: npm run flujo
// Solo el recorrido de la expedición: npm run flujo -- --expedicion
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const ONLY_RIDE = process.argv.includes('--expedicion');
const VIEWS = ONLY_RIDE ? [''] : ['', 'workouts', 'prepare', 'expedition', 'training', 'history', 'settings', 'diagnostics', 'probe', 'cyclist', 'ride', 'game'];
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
if (!ONLY_RIDE) await visitAll(flaky, ['cyclist', 'ride', 'game', 'workouts'], 'modelos cortados', { allowNetworkErrors: true });

// Expedición de verdad: elegir entreno, prepararlo y salir en modo demo. Con `leave`, se abandona mientras aún cargan los modelos.
async function rideDemo(context, label, { leave = false } = {}) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  try {
    await page.goto(`${url}#/workouts`);
    await page.waitForFunction(() => document.querySelector('#app')?.innerText.trim().length > 50);
    await page.evaluate(() => [...document.querySelectorAll('[role=button],article,div')].find((el) => window.getComputedStyle(el).cursor === 'pointer').click());
    await page.locator('button', { hasText: 'Probar en modo demo' }).click({ timeout: 8000 });
    await page.waitForFunction(() => location.hash === '#/expedition' && document.querySelector('canvas'), null, { timeout: 8000 });
    if (leave) {
      await page.evaluate(() => { location.hash = '#/history'; });
      await page.waitForTimeout(4500); // Más que el margen de 3 s que se da a los modelos.
      if (await page.locator('canvas').count()) errors.push('la escena sigue viva tras salir');
      const started = await page.evaluate(() => (window.smartTrainerDebug?.getLog() || []).some((entry) => entry.event === 'controller.start'));
      if (started) errors.push('ha arrancado una sesión después de salir');
    } else {
      await page.waitForFunction(() => /OBJETIVO \d+ W/i.test(document.body.innerText), null, { timeout: 12000 });
    }
  } catch (error) { errors.push(error.message.split('\n')[0]); }
  console.log(`${errors.length ? 'MAL ' : 'bien'} ${label}${errors.length ? ` · ${errors[0].slice(0, 200)}` : ''}`);
  if (errors.length) failures.push(label);
  await page.close();
}

const slow = await browser.newContext({ serviceWorkers: 'allow' });
await slow.route(/\.glb/, (route) => new Promise((resolve) => setTimeout(resolve, 6000)).then(() => route.continue()).catch(() => {}));
await Promise.all([rideDemo(normal, 'expedición en demo'), rideDemo(slow, 'salir de la expedición mientras carga', { leave: true })]);

await normal.setOffline(true);
await visitAll(normal, VIEWS, 'sin red', { allowNetworkErrors: true });

await browser.close();
await new Promise((resolve) => server.httpServer.close(resolve));
console.log(failures.length ? `${failures.length} fallos` : 'Todo bien');
process.exit(failures.length ? 1 : 0);
