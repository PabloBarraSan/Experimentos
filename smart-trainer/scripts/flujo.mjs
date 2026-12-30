// Abre la app compilada en el Chrome del ordenador, sin ventana, y comprueba que ninguna pantalla sale en blanco ni da errores:
// con red normal, con el primer intento de cada modelo 3D cortado y sin red tras la primera visita. Uso: npm run flujo
// Solo el recorrido de la expedición: npm run flujo -- --expedicion
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const ONLY_RIDE = process.argv.includes('--expedicion');
const VIEWS = ONLY_RIDE ? [''] : ['', 'workouts', 'prepare', 'expedition', 'training', 'history', 'settings', 'diagnostics', 'probe', 'cadence', 'cyclist', 'ride', 'game'];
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

// Rodillo Bluetooth simulado, ya vinculado: la app lo conecta sola al abrir. `trainer.drop()` lo corta y `trainer.back()` lo devuelve.
function installFakeTrainer() {
  const uuid = (value) => (typeof value === 'number' ? value : parseInt(String(value).slice(4, 8), 16));
  const chars = new Map();
  const makeChar = (id) => {
    const target = new EventTarget();
    const notify = (bytes) => {
      Object.defineProperty(target, 'value', { value: new DataView(new Uint8Array(bytes).buffer), configurable: true });
      target.dispatchEvent(new Event('characteristicvaluechanged'));
    };
    return Object.assign(target, {
      notify,
      startNotifications: async () => {},
      readValue: async () => new DataView(new ArrayBuffer(8)),
      writeValue: async (data) => { if (id === 0x2AD9) setTimeout(() => notify([0x80, new Uint8Array(data.buffer || data)[0], 1]), 5); },
    });
  };
  const device = new EventTarget();
  let reachable = true;
  const gatt = {
    connected: false,
    connect: async () => {
      if (!reachable) throw Object.assign(new Error('Fuera de alcance'), { name: 'NetworkError' });
      gatt.connected = true;
      return { getPrimaryService: async () => ({ getCharacteristic: async (value) => {
        const id = uuid(value);
        if (!chars.has(id)) chars.set(id, makeChar(id));
        return chars.get(id);
      } }) };
    },
    disconnect: () => { gatt.connected = false; },
  };
  Object.assign(device, { id: 'fake', name: 'Rodillo simulado', gatt });
  // Velocidad 28 km/h, cadencia 85 rpm, potencia 180 W.
  setInterval(() => { if (gatt.connected) chars.get(0x2AD2)?.notify(window.trainer.frame); }, 250);
  Object.defineProperty(navigator, 'bluetooth', { value: { getDevices: async () => [device] } });
  localStorage.setItem('bt_last_device', JSON.stringify({ id: 'fake', name: 'Rodillo simulado' }));
  window.trainer = {
    frame: [0x44, 0, 0xF0, 0x0A, 170, 0, 180, 0],
    drop: () => { reachable = false; gatt.connected = false; device.dispatchEvent(new Event('gattserverdisconnected')); },
    back: () => { reachable = true; },
    connected: () => gatt.connected,
  };
}

async function trainerCut(view, selector) {
  const label = `corte del rodillo en ${view}`;
  const context = await browser.newContext({ serviceWorkers: 'allow' });
  await context.addInitScript(installFakeTrainer);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(`${url}#/${view}`);
    await page.waitForSelector(selector);
    await page.waitForTimeout(3500); // La conexión automática sale a los 1,5 s.
    await page.evaluate((css) => { document.querySelector(css).dataset.original = 'si'; window.trainer.drop(); }, selector);
    await page.waitForSelector('#reconnect-notice', { timeout: 2000 });
    await page.waitForTimeout(1500);
    await page.evaluate(() => window.trainer.back());
    await page.waitForSelector('#reconnect-notice', { state: 'detached', timeout: 12000 });
    if (!(await page.evaluate(() => window.trainer.connected()))) errors.push('el rodillo no ha vuelto a conectarse');
    if (!(await page.locator(`${selector}[data-original=si]`).count())) errors.push('la pantalla se ha vuelto a montar: se pierde la salida');
  } catch (error) { errors.push(error.message.split('\n')[0]); }
  console.log(`${errors.length ? 'MAL ' : 'bien'} ${label}${errors.length ? ` · ${errors[0].slice(0, 200)}` : ''}`);
  if (errors.length) failures.push(label);
  await context.close();
}

// Un D100 que manda 130 rpm mientras se pedalea a 65: hay que acabar viendo 65.
async function calibrateCadence() {
  const label = 'calibrar la cadencia de una marcha';
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript(installFakeTrainer);
  await context.addInitScript(() => { window.trainer.frame = [0x40, 0, 0x04, 0x0B, 100, 0, 0x20, 0x08, 0, 0, 0, 0, 0, 0, 0, 0]; });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(`${url}#/cadence`);
    await page.waitForFunction(() => /El rodillo manda 130 rpm/.test(document.body.innerText), null, { timeout: 10000 });
    await page.selectOption('select[aria-label=Plato]', '38');
    await page.selectOption('select[aria-label=Piñón]', '12');
    await page.click('[data-cadence-start]');
    if (process.env.CAPTURA) await page.screenshot({ path: `${process.env.CAPTURA}/cadencia.png`, fullPage: true });
    await page.waitForFunction(() => /Ya está corregido para la marcha 38x12/.test(document.querySelector('[data-cadence-status]').innerText), null, { timeout: 35000 });
    await page.waitForFunction(() => [...document.querySelectorAll('strong')].some((el) => el.innerText === '65 rpm'), null, { timeout: 4000 });
    await page.goto(`${url}#/workouts`);
    await page.waitForFunction(() => document.querySelector('#app')?.innerText.trim().length > 50);
    await page.evaluate(() => [...document.querySelectorAll('[role=button],article,div')].find((el) => window.getComputedStyle(el).cursor === 'pointer').click());
    await page.waitForFunction(() => /Marcha 38x12 calibrada/.test(document.querySelector('[data-cadence-gear-status]')?.innerText), null, { timeout: 8000 });
    if (process.env.CAPTURA) await page.screenshot({ path: `${process.env.CAPTURA}/preparar.png`, fullPage: true });
  } catch (error) { errors.push(error.message.split('\n')[0]); }
  console.log(`${errors.length ? 'MAL ' : 'bien'} ${label}${errors.length ? ` · ${errors[0].slice(0, 200)}` : ''}`);
  if (errors.length) failures.push(label);
  await context.close();
}

const slow = await browser.newContext({ serviceWorkers: 'allow' });
await slow.route(/\.glb/, (route) => new Promise((resolve) => setTimeout(resolve, 6000)).then(() => route.continue()).catch(() => {}));
const calibration = ONLY_RIDE ? null : calibrateCadence();
await Promise.all([trainerCut('ride', '[data-ride-view]'), trainerCut('game', '[data-game-view]')]);
await calibration; // Antes de la expedición: con otra pantalla en marcha se pasa de los tiempos de espera.
await Promise.all([rideDemo(normal, 'expedición en demo'), rideDemo(slow, 'salir de la expedición mientras carga', { leave: true })]);

await normal.setOffline(true);
await visitAll(normal, VIEWS, 'sin red', { allowNetworkErrors: true });

await browser.close();
await new Promise((resolve) => server.httpServer.close(resolve));
console.log(failures.length ? `${failures.length} fallos` : 'Todo bien');
process.exit(failures.length ? 1 : 0);
