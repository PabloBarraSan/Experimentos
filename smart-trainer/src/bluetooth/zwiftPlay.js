/**
 * Zwift Play BLE controller module
 * Connects to Zwift Play left/right pads, handshake (ECDH + HKDF + AES-CCM), decrypts button notifications.
 * Ref: https://www.makinolo.com/blog/2023/10/08/connecting-to-zwift-play-controllers/
 */

import { decryptAesCcm } from './aesCcm.js';
import { createRetryWait, reconnectWithBackoff, withTimeout } from './reconnect.js';

const ZWIFT_PLAY_SERVICE = '00000001-19ca-4651-86e5-fa29dcdd09d1';
const MEASUREMENT_UUID = '00000002-19ca-4651-86e5-fa29dcdd09d1';
const CONTROL_POINT_UUID = '00000003-19ca-4651-86e5-fa29dcdd09d1';
const COMMAND_RESPONSE_UUID = '00000004-19ca-4651-86e5-fa29dcdd09d1';

const RIDEON_PREFIX = new Uint8Array([0x52, 0x69, 0x64, 0x65, 0x4f, 0x6e]); // "RideOn"
const APP_KEY_PREFIX = new Uint8Array([0x52, 0x69, 0x64, 0x65, 0x4f, 0x6e, 0x01, 0x02]);

const OPCODE_BUTTON_STATUS = 0x07;
const OPCODE_IDLE = 0x15;

const BUTTON_TAGS = {
    0x08: 'pad',
    0x10: 'Y',
    0x18: 'Z',
    0x20: 'A',
    0x28: 'B',
    0x30: 'ONOFF',
    0x38: 'Shifter',
    0x40: 'joystick',
    0x48: 'brake',
};

export const ZWIFT_PLAY_STATE = {
    DISCONNECTED: 'disconnected',
    CONNECTING: 'connecting',
    CONNECTED: 'connected',
    RECONNECTING: 'reconnecting',
};

// Conectar un mando incluye el intercambio de claves, que ya espera hasta 10 s por su cuenta.
const ATTEMPT_TIMEOUT_MS = 20000;
const CACHE_KEY = 'zwift_play_devices';
const REQUEST_FILTERS = [
    { name: 'Zwift Play' },
    { name: 'Zwift Click' },
    { namePrefix: 'Zwift' },
    { services: [ZWIFT_PLAY_SERVICE] },
];

const wantDebug = typeof localStorage !== 'undefined' && localStorage.getItem('smartTrainer_debug') === '1';

function log(...args) {
    if (wantDebug) console.log('[ZwiftPlay]', ...args);
}

/**
 * Parse protobuf-style tag/value pairs from decrypted payload (after opcode 0x07)
 * Returns { pad: 0|1, Y: 0|1, Z: 0|1, A: 0|1, B: 0|1, ONOFF: 0|1, ... } (0 = pressed)
 */
function parseButtonPayload(data) {
    const result = { pad: undefined };
    let i = 0;
    while (i < data.length) {
        const tag = data[i];
        if (tag === undefined) break;
        const fieldNum = tag >> 3;
        const wireType = tag & 7;
        i += 1;
        if (wireType !== 0) continue;
        let value = 0;
        let shift = 0;
        while (i < data.length) {
            const b = data[i++];
            value |= (b & 0x7f) << shift;
            if ((b & 0x80) === 0) break;
            shift += 7;
        }
        const name = BUTTON_TAGS[tag];
        if (name) result[name] = value;
    }
    return result;
}

/**
 * Single Zwift Play device session (one left or one right pad)
 */
class ZwiftPlayDeviceSession {
    constructor(device, pad = null) {
        this.device = device;
        this.pad = pad;
        this.server = null;
        this.measurementChar = null;
        this.controlPointChar = null;
        this.commandResponseChar = null;
        this.sharedKey = null;
        this.sendCounter = 0;
        this.onButton = null;
    }

    async connect() {
        log('Connecting GATT...', this.device.name);
        this.server = await this.device.gatt.connect();
        const service = await this.server.getPrimaryService(ZWIFT_PLAY_SERVICE);
        this.measurementChar = await service.getCharacteristic(MEASUREMENT_UUID);
        this.controlPointChar = await service.getCharacteristic(CONTROL_POINT_UUID);
        this.commandResponseChar = await service.getCharacteristic(COMMAND_RESPONSE_UUID);
        await this.doHandshake();
        this.commandResponseChar.addEventListener('characteristicvaluechanged', this.handleIndicationBound = (e) => this.handleIndication(e));
        await this.commandResponseChar.startNotifications();
        await this.measurementChar.startNotifications();
        this.measurementChar.addEventListener('characteristicvaluechanged', this.handleMeasurementBound = (e) => this.handleMeasurement(e));
        log('Handshake done, subscribed to Measurement');
    }

    async doHandshake() {
        const keyPair = await crypto.subtle.generateKey(
            { name: 'ECDH', namedCurve: 'P-256' },
            true,
            ['deriveBits']
        );
        await this.commandResponseChar.startNotifications();
        const pubKeyJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
        const x = base64urlToUint8(pubKeyJwk.x);
        const y = base64urlToUint8(pubKeyJwk.y);
        const appPubKeyRaw = new Uint8Array(64);
        appPubKeyRaw.set(x.length >= 32 ? x.subarray(-32) : new Uint8Array(32).fill(0).set(x, 32 - x.length), 0);
        appPubKeyRaw.set(y.length >= 32 ? y.subarray(-32) : new Uint8Array(32).fill(0).set(y, 32 - y.length), 32);
        const toSend = new Uint8Array(APP_KEY_PREFIX.length + appPubKeyRaw.length);
        toSend.set(APP_KEY_PREFIX, 0);
        toSend.set(appPubKeyRaw, APP_KEY_PREFIX.length);
        // Se escucha antes de escribir: el mando puede contestar antes de que termine la escritura.
        const devicePubKey = new Promise((resolve, reject) => {
            const handler = (e) => {
                const v = e.target.value;
                if (!v || v.byteLength < 8 + 64) return;
                const buf = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
                if (buf[0] !== 0x52 || buf[1] !== 0x69) return;
                this.commandResponseChar.removeEventListener('characteristicvaluechanged', handler);
                const keyBytes = buf.subarray(8, 8 + 64);
                resolve(keyBytes);
            };
            this.commandResponseChar.addEventListener('characteristicvaluechanged', handler);
            setTimeout(() => {
                this.commandResponseChar.removeEventListener('characteristicvaluechanged', handler);
                reject(new Error('Handshake timeout waiting for device public key'));
            }, 10000);
        });
        devicePubKey.catch(() => {}); // Si falla la escritura, nadie llega a esperarla.
        await this.controlPointChar.writeValue(toSend);
        const devicePubKeyRaw = await devicePubKey;

        const appPubKeyCrypto = await crypto.subtle.importKey(
            'raw',
            pointToUncompressed(appPubKeyRaw),
            { name: 'ECDH', namedCurve: 'P-256' },
            false,
            []
        );
        const devicePubKeyCrypto = await crypto.subtle.importKey(
            'raw',
            pointToUncompressed(devicePubKeyRaw),
            { name: 'ECDH', namedCurve: 'P-256' },
            false,
            []
        );
        const ecdhBits = await crypto.subtle.deriveBits(
            { name: 'ECDH', public: devicePubKeyCrypto },
            keyPair.privateKey,
            256
        );
        const salt = new Uint8Array(devicePubKeyRaw.length + appPubKeyRaw.length);
        salt.set(devicePubKeyRaw, 0);
        salt.set(appPubKeyRaw, devicePubKeyRaw.length);
        const hkdfKey = await crypto.subtle.importKey(
            'raw',
            ecdhBits,
            { name: 'HKDF' },
            false,
            ['deriveBits']
        );
        const derived = await crypto.subtle.deriveBits(
            {
                name: 'HKDF',
                hash: 'SHA-256',
                salt,
                info: new Uint8Array(0),
            },
            hkdfKey,
            36 * 8
        );
        this.sharedKey = new Uint8Array(derived);
        log('HKDF key derived, 36 bytes');
    }

    handleIndication(event) {
        const v = event.target.value;
        if (!v || v.byteLength < 8) return;
    }

    async handleMeasurement(event) {
        if (!this.sharedKey) return;
        const v = event.target.value;
        if (!v || v.byteLength < 4 + 1 + 4) return;
        const packet = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
        try {
            const { plaintext, authOk } = await decryptAesCcm(this.sharedKey, packet);
            if (!authOk) return;
            if (plaintext.length === 1 && plaintext[0] === OPCODE_IDLE) return;
            if (plaintext[0] !== OPCODE_BUTTON_STATUS) return;
            const payload = plaintext.subarray(1);
            const buttons = parseButtonPayload(payload);
            const padName = buttons.pad === 1 ? 'left' : 'right';
            if (this.pad === null) this.pad = padName;
            Object.keys(buttons).forEach((key) => {
                if (key === 'pad' || key === 'joystick' || key === 'brake') return;
                const pressed = buttons[key] === 0;
                if (this.onButton) this.onButton({ button: key, pressed, pad: padName });
            });
        } catch (err) {
            log('Decrypt error', err);
        }
    }

    /** Suelta los listeners sin tocar la conexión. */
    release() {
        if (this.measurementChar && this.handleMeasurementBound) {
            this.measurementChar.removeEventListener('characteristicvaluechanged', this.handleMeasurementBound);
        }
        if (this.commandResponseChar && this.handleIndicationBound) {
            this.commandResponseChar.removeEventListener('characteristicvaluechanged', this.handleIndicationBound);
        }
    }

    disconnect() {
        this.release();
        if (this.device && this.device.gatt && this.device.gatt.connected) {
            this.device.gatt.disconnect();
        }
    }
}

function base64urlToUint8(str) {
    let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
    const pad = (4 - (base64.length % 4)) % 4;
    if (pad) base64 += '='.repeat(pad);
    const bin = atob(base64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
}

function pointToUncompressed(xy64) {
    const out = new Uint8Array(65);
    out[0] = 0x04;
    out.set(xy64, 1);
    return out;
}

/**
 * Gestor de los mandos: uno o dos a la vez, con sus botones juntos.
 * Un mando que se cae se reintenta sin límite mientras el otro sigue funcionando.
 */
export class ZwiftPlayManager {
    constructor() {
        this.state = ZWIFT_PLAY_STATE.DISCONNECTED;
        this.sessions = [];
        this.lost = new Map(); // BluetoothDevice → su bucle de reconexión
        this.reconnectDelays = undefined; // Las de reconnect.js
        this.retryWait = createRetryWait();
        this.onStateChange = null;
        this.onButton = null;
        this.cachedDevices = this.loadCachedDevices();
    }

    /** El arranque de la app solo intenta reconectar si hay algún mando guardado. */
    get cachedDevice() {
        return this.cachedDevices[0] || null;
    }

    loadCachedDevices() {
        try {
            const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || '[]');
            return Array.isArray(cached) ? cached : [];
        } catch {
            return [];
        }
    }

    saveCachedDevice({ id, name }) {
        this.cachedDevices = [{ id, name }, ...this.cachedDevices.filter((cached) => cached.id !== id)].slice(0, 2);
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(this.cachedDevices)); } catch { /* sin caché, se vincula a mano */ }
    }

    setState(s) {
        this.state = s;
        if (this.onStateChange) this.onStateChange(s);
    }

    /** El estado que corresponde a los mandos que hay ahora. */
    settleState() {
        if (this.sessions.length) this.setState(ZWIFT_PLAY_STATE.CONNECTED);
        else this.setState(this.lost.size ? ZWIFT_PLAY_STATE.RECONNECTING : ZWIFT_PLAY_STATE.DISCONNECTED);
    }

    isConnected() {
        return this.state === ZWIFT_PLAY_STATE.CONNECTED && this.sessions.length > 0;
    }

    /** Un intento completo de conexión; `isCurrent` descarta el que termina cuando ya no toca. */
    async openSession(device, isCurrent = () => true) {
        const session = new ZwiftPlayDeviceSession(device);
        session.onButton = (ev) => {
            if (this.onButton) this.onButton(ev);
        };
        try {
            await session.connect();
            if (!isCurrent()) throw new Error('Intento de conexión abandonado');
        } catch (error) {
            session.release();
            throw error;
        }
        session.handleDisconnectedBound = () => this.handleDisconnected(session);
        device.addEventListener('gattserverdisconnected', session.handleDisconnectedBound);
        this.sessions.push(session);
        return session;
    }

    async pair(requestOptions) {
        if (!navigator.bluetooth) {
            throw new Error('Web Bluetooth no disponible');
        }
        try {
            // Abrir selector SIN tocar la UI: si hacemos setState aquí, el re-render puede cerrar el cuadro del navegador
            const device = await navigator.bluetooth.requestDevice({ ...requestOptions, optionalServices: [ZWIFT_PLAY_SERVICE] });
            if (this.sessions.some((s) => s.device === device)) {
                throw new Error('Ese mando ya está conectado');
            }
            this.lost.delete(device); // Si se estaba reintentando, manda el usuario.
            this.setState(ZWIFT_PLAY_STATE.CONNECTING);
            await this.openSession(device);
            this.saveCachedDevice(device);
            log('Zwift Play controller connected', this.sessions.length);
            return device;
        } finally {
            this.settleState();
        }
    }

    connect() {
        return this.pair({ filters: REQUEST_FILTERS });
    }

    /**
     * Conectar mostrando todos los dispositivos BLE (fallback si el filtro no encuentra el mando).
     * El usuario debe elegir el dispositivo "Zwift Play" de la lista.
     */
    connectAcceptAll() {
        return this.pair({ acceptAllDevices: true });
    }

    async connectSecond() {
        if (this.sessions.length === 0) return null;
        return this.pair({ filters: REQUEST_FILTERS });
    }

    /** Al abrir la app: mandos ya vinculados, sin selector. Devuelve null si no se conecta ninguno. */
    async reconnectSilently() {
        if (!this.cachedDevices.length || !navigator.bluetooth?.getDevices) return null;
        const known = new Set(this.cachedDevices.map((cached) => cached.id));
        const devices = (await navigator.bluetooth.getDevices()).filter((device) => known.has(device.id));
        let connected = null;
        for (const device of devices) {
            if (this.sessions.some((s) => s.device === device) || this.lost.has(device)) continue;
            let current = true;
            try {
                await withTimeout(this.openSession(device, () => current), ATTEMPT_TIMEOUT_MS, () => {
                    current = false;
                    device.gatt?.disconnect();
                });
                connected = device;
            } catch (error) {
                log('Silent reconnect failed', device.name, error);
            }
        }
        if (connected) this.settleState();
        return connected;
    }

    async handleDisconnected(session) {
        if (!this.sessions.includes(session)) return;
        this.dropSession(session);
        const { device } = session;
        const loop = { attempt: 0 };
        this.lost.set(device, loop);
        this.settleState();
        const superseded = () => this.lost.get(device) !== loop;
        const cancelAttempt = () => {
            loop.attempt++; // El intento en curso deja de valer aunque termine bien.
            if (superseded()) return;
            try { device.gatt?.disconnect(); } catch { /* nada que cancelar */ }
        };
        const reconnected = await reconnectWithBackoff({
            connect: () => {
                const attempt = ++loop.attempt;
                return this.openSession(device, () => !superseded() && attempt === loop.attempt);
            },
            shouldStop: superseded,
            delays: this.reconnectDelays,
            forever: true,
            attemptTimeoutMs: ATTEMPT_TIMEOUT_MS,
            wait: this.retryWait.wait,
            onFailure: (attempt, error) => {
                log('Reconnect attempt failed', attempt, error);
                cancelAttempt();
            },
            onAttemptTimeout: cancelAttempt,
        });
        if (!reconnected) return;
        this.lost.delete(device);
        this.settleState();
    }

    /** Reintenta ya si hay una espera en curso (al volver a la pestaña). */
    retryNow() {
        this.retryWait.skip();
    }

    dropSession(session) {
        this.sessions = this.sessions.filter((s) => s !== session);
        session.device.removeEventListener('gattserverdisconnected', session.handleDisconnectedBound);
        session.release();
    }

    disconnect() {
        const waiting = [...this.lost.keys()];
        this.lost.clear();
        [...this.sessions].forEach((session) => {
            this.dropSession(session);
            session.disconnect();
        });
        waiting.forEach((device) => { try { device.gatt?.disconnect(); } catch { /* nada que cancelar */ } });
        this.setState(ZWIFT_PLAY_STATE.DISCONNECTED);
    }
}

/** Mapeo de botones Zwift Play/Click → acciones del juego. Sirve para ambos mandos (flechas y botones). */
export const PLAY_BUTTON_TO_ACTION = {
    Y: 'jump',      // flecha arriba o botón Y
    A: 'jump',      // flecha derecha o botón A
    B: 'duck',      // flecha abajo o botón B
    Z: 'duck',     // flecha izquierda o botón Z
    ONOFF: 'pause',
    Shifter: 'jump', // palanca/cambio en algunos mandos
};
