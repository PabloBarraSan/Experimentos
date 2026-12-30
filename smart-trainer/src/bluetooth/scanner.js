/**
 * Bluetooth Scanner - Gestión de conexión BLE
 * Smart Trainer Controller
 */

import { FTMS_UUIDS, parseIndoorBikeData, parseFitnessMachineFeature, parseSupportedPowerRange, parseSupportedResistanceRange } from './ftms.js';

const MAX_DIAGNOSTIC_FRAMES = 600;

// Intentos automáticos antes de ofrecer el botón de reconexión manual (se sigue reintentando).
const MANUAL_RECONNECT_AFTER_ATTEMPTS = 5;

// Un intento incluye descubrir el servicio y pedir el control, que ya espera hasta 10 s por su cuenta.
const TRAINER_ATTEMPT_TIMEOUT_MS = 20000;

// Tanto silencio puede ser un corte del que el navegador no ha avisado, o un rodillo parado: se le pregunta.
const TRAINER_SILENCE_TIMEOUT_MS = 10000;
const PROBE_TIMEOUT_MS = 4000;
const PROBE_RETRY_MS = 2000;

function dataViewToDiagnosticFrame(dataView, timestamp = Date.now()) {
    const bytes = Array.from(
        new Uint8Array(dataView.buffer, dataView.byteOffset, dataView.byteLength)
    );
    return {
        timestamp,
        byteLength: dataView.byteLength,
        bytes,
        hex: bytes.map((byte) => byte.toString(16).padStart(2, '0')).join(' '),
    };
}

function appendBounded(collection, item, limit = MAX_DIAGNOSTIC_FRAMES) {
    collection.push(item);
    if (collection.length > limit) collection.shift();
}

/**
 * Analizador de correlación para encontrar cadencia oculta (Van Rysel D100).
 * Imprime los 16 bytes y resalta los que podrían ser cadencia (30–120 rpm).
 * Usar solo en desarrollo (LOG_LEVEL DEBUG).
 */
function debugRawBytes(dataView) {
    if (!dataView || dataView.byteLength < 6) return;
    const raw = Array.from(new Uint8Array(dataView.buffer, dataView.byteOffset, dataView.byteLength));
    const timestamp = new Date().toLocaleTimeString();
    const hexString = raw.map(b => b.toString(16).padStart(2, '0')).join(' ');
    console.log(`[BT_RAW] ${timestamp} | Bytes: ${hexString}`);
    if (raw[6] > 0) {
        console.log(`%c Posible Cadencia (Byte 6): ${raw[6]}`, 'color: #00d4aa; font-weight: bold');
    }
    if (raw[10] > 0) {
        console.log(`%c Posible Dato Extra (Byte 10): ${raw[10]}`, 'color: #ffcc00');
    }
}
import { CommandQueue } from './commands.js';
import { RECONNECT_DELAYS_MS, createRetryWait, reconnectWithBackoff, withTimeout } from './reconnect.js';
import { logActiveSessionEvent } from '../diagnostics/SessionDebugLogger.js';
import { loadSettings } from '../storage/settings.js';

// Estados de conexión
export const CONNECTION_STATE = {
    DISCONNECTED: 'disconnected',
    SCANNING: 'scanning',
    CONNECTING: 'connecting',
    CONNECTING_GATT: 'connecting_gatt',
    DISCOVERING_SERVICES: 'discovering_services',
    SUBSCRIBING: 'subscribing',
    CONNECTED: 'connected',
    RECONNECTING: 'reconnecting',
};

// Niveles de logging
const LOG_LEVELS = {
    DEBUG: 0,
    INFO: 1,
    WARN: 2,
    ERROR: 3,
};

// INFO por defecto; DEBUG solo si se pide explícitamente (localStorage smartTrainer_debug = 1)
const wantDebug = typeof localStorage !== 'undefined' && localStorage.getItem('smartTrainer_debug') === '1';
const LOG_LEVEL = wantDebug ? LOG_LEVELS.DEBUG : LOG_LEVELS.INFO;

/**
 * Sistema de logging estructurado
 */
class Logger {
    constructor(prefix = 'BT') {
        this.prefix = prefix;
    }
    
    debug(message, ...args) {
        if (LOG_LEVEL <= LOG_LEVELS.DEBUG) {
            console.log(`[${this.prefix}] DEBUG:`, message, ...args);
        }
    }
    
    info(message, ...args) {
        if (LOG_LEVEL <= LOG_LEVELS.INFO) {
            console.log(`[${this.prefix}]`, message, ...args);
        }
    }
    
    warn(message, ...args) {
        if (LOG_LEVEL <= LOG_LEVELS.WARN) {
            console.warn(`[${this.prefix}] WARN:`, message, ...args);
        }
    }
    
    error(message, ...args) {
        if (LOG_LEVEL <= LOG_LEVELS.ERROR) {
            console.error(`[${this.prefix}] ERROR:`, message, ...args);
        }
    }
}

/**
 * Categorización de errores Bluetooth
 */
class BluetoothError extends Error {
    constructor(message, code, originalError = null) {
        super(message);
        this.name = 'BluetoothError';
        this.code = code;
        this.originalError = originalError;
    }
    
    static fromError(error) {
        const errorMap = {
            'NetworkError': 'Error de red. Verifica que el dispositivo esté encendido y cerca.',
            'SecurityError': 'Error de seguridad. Asegúrate de estar en HTTPS.',
            'NotFoundError': 'Dispositivo no encontrado.',
            'InvalidStateError': 'El dispositivo no está en un estado válido.',
            'GATTError': 'Error de comunicación GATT.',
        };
        
        const userMessage = errorMap[error.name] || `Error de conexión: ${error.message}`;
        return new BluetoothError(userMessage, error.name, error);
    }
    
    getUserMessage() {
        return this.message;
    }
}

/**
 * Verificar soporte de Web Bluetooth
 * 
 * LIMITACIONES IMPORTANTES DE WEB BLUETOOTH:
 * 
 * 1. No se puede mantener la conexión entre sesiones:
 *    - Al cerrar/recargar la app, la conexión se pierde
 *    - No hay forma de mantener la conexión activa entre reinicios
 * 
 * 2. Requiere interacción del usuario:
 *    - La primera conexión SIEMPRE requiere que el usuario seleccione el dispositivo
 *    - requestDevice() siempre muestra el selector del sistema
 * 
 * 3. Reconexión automática limitada:
 *    - getDevices() (Chrome 85+) permite reconectar sin selector si el dispositivo
 *      ya fue permitido previamente
 *    - Solo funciona si el navegador tiene el dispositivo en su lista de permitidos
 *    - No funciona en todos los navegadores (solo Chrome/Edge modernos)
 * 
 * 4. PWA vs Web:
 *    - Las PWAs tienen las mismas limitaciones que las webs
 *    - No hay diferencia en el comportamiento de Bluetooth
 */
export function checkBluetoothSupport() {
    if (!navigator.bluetooth) {
        return {
            supported: false,
            reason: 'Tu navegador no soporta Web Bluetooth. Usa Chrome, Edge u Opera.',
        };
    }
    
    // Verificar si estamos en HTTPS o localhost
    if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
        return {
            supported: false,
            reason: 'Web Bluetooth requiere HTTPS. Accede desde una conexión segura.',
        };
    }
    
    return { supported: true };
}

/**
 * Gestor de conexión Bluetooth
 */
export class BluetoothManager {
    constructor(callbacks = {}) {
        this.device = null;
        this.server = null;
        this.service = null;
        this.characteristics = {};
        this.state = CONNECTION_STATE.DISCONNECTED;
        this.commandQueue = null;
        this.reconnecting = false;
        this.reconnectRun = 0;
        this.reconnectAttempts = 0;
        this.reconnectDelays = RECONNECT_DELAYS_MS;
        this.retryWait = createRetryWait();
        this.connectRun = 0;
        this.silenceTimeoutMs = TRAINER_SILENCE_TIMEOUT_MS;
        this.probeRetryMs = PROBE_RETRY_MS;
        this.silenceTimer = null;
        this.lastFrameAt = 0;
        this.needsManualReconnect = false; // La UI ofrece reconectar a mano
        this.dataCallback = null;
        this.isManualDisconnect = false; // Flag para distinguir desconexión manual
        this.lastDataTimestamp = 0; // Para debounce de datos
        this.dataDebounceMs = 50; // Debounce de 50ms para datos
        this.lastIndoorBikeFlags = null; // Para detectar cambios de flags FTMS (p. ej. D100 0x40 -> 0x42)
        this.telemetryObservers = new Set();
        this.capabilities = null; // Capacidades del dispositivo
        this.diagnosticFrames = {
            indoorBikeData: [],
            status: [],
            controlPoint: [],
        };
        
        // Logger
        this.logger = new Logger('BluetoothManager');
        
        // Bind handlers para poder removerlos correctamente
        this.handleIndoorBikeDataBound = (event) => this.handleIndoorBikeData(event);
        this.handleStatusChangeBound = (event) => this.handleStatusChange(event);
        this.handleControlPointResponseBound = (event) => this.handleControlPointResponse(event);
        this.handleDeviceDisconnectedBound = () => this.handleDisconnection();
        
        // Callbacks
        this.onStateChange = callbacks.onStateChange || (() => {});
        this.onDeviceConnected = callbacks.onDeviceConnected || (() => {});
        this.onDeviceDisconnected = callbacks.onDeviceDisconnected || (() => {});
        this.onDataReceived = callbacks.onDataReceived || (() => {});
        this.onError = callbacks.onError || console.error;
        
        // Cargar dispositivo guardado
        this.loadCachedDevice();
    }
    
    /**
     * Cargar dispositivo guardado del cache
     */
    loadCachedDevice() {
        try {
            const cached = localStorage.getItem('bt_last_device');
            if (cached) {
                this.cachedDevice = JSON.parse(cached);
                this.logger.debug('Dispositivo cacheado encontrado:', this.cachedDevice);
            }
        } catch (e) {
            this.logger.warn('Error al cargar dispositivo cacheado:', e);
        }
    }
    
    /**
     * Guardar dispositivo en cache
     */
    saveCachedDevice(device) {
        try {
            const deviceInfo = {
                id: device.id,
                name: device.name,
                timestamp: Date.now(),
            };
            localStorage.setItem('bt_last_device', JSON.stringify(deviceInfo));
            this.cachedDevice = deviceInfo;
            this.logger.debug('Dispositivo guardado en cache:', deviceInfo);
        } catch (e) {
            this.logger.warn('Error al guardar dispositivo en cache:', e);
        }
    }
    
    /**
     * Limpiar cache de dispositivo
     */
    clearCachedDevice() {
        try {
            localStorage.removeItem('bt_last_device');
            this.cachedDevice = null;
            this.logger.debug('Cache de dispositivo limpiado');
        } catch (e) {
            this.logger.warn('Error al limpiar cache:', e);
        }
    }
    
    /**
     * Intentar reconectar usando getDevices() (sin mostrar selector)
     * Solo funciona si el dispositivo ya fue permitido previamente
     */
    async reconnectSilently() {
        if (!this.cachedDevice) {
            return null;
        }
        
        // Verificar si getDevices() está disponible (Chrome 85+)
        if (!navigator.bluetooth.getDevices) {
            this.logger.debug('getDevices() no está disponible en este navegador');
            return null;
        }
        
        try {
            this.logger.info('Intentando reconexión silenciosa a:', this.cachedDevice.name);
            const devices = await navigator.bluetooth.getDevices();
            
            // Buscar el dispositivo cacheado en la lista de dispositivos permitidos
            const cachedDevice = devices.find(d => d.id === this.cachedDevice.id);
            
            if (cachedDevice) {
                this.logger.info('Dispositivo permitido encontrado, intentando conectar...');
                this.device = cachedDevice;
                this.isManualDisconnect = false;
                
                this.attachDeviceDisconnectListener();
                
                // Intentar conectar
                await this.connect();
                return this.device;
            } else {
                this.logger.debug('Dispositivo no encontrado en la lista de permitidos');
                return null;
            }
        } catch (error) {
            this.logger.warn('Error en reconexión silenciosa:', error);
            return null;
        }
    }
    
    /**
     * Reconectar al último dispositivo conocido
     * Primero intenta reconexión silenciosa (sin selector), si falla muestra el selector
     */
    async reconnectToCachedDevice() {
        if (!this.cachedDevice) {
            throw new BluetoothError('No hay dispositivo guardado para reconectar', 'NO_CACHED_DEVICE');
        }
        
        this.logger.info('Iniciando reconexión a dispositivo guardado:', this.cachedDevice.name);
        this.isManualDisconnect = false; // Reset flag
        
        // Intentar primero reconexión silenciosa (sin mostrar selector)
        try {
            const device = await this.reconnectSilently();
            if (device) {
                this.logger.info('Reconexión silenciosa exitosa');
                return device;
            }
        } catch (error) {
            this.logger.debug('Reconexión silenciosa falló, usando selector:', error);
        }
        
        // Si la reconexión silenciosa falla, usar el método normal con selector
        // Nota: Web Bluetooth requiere interacción del usuario para la primera conexión
        // o si el dispositivo no está en la lista de permitidos
        try {
            return await this.scan();
        } catch (error) {
            // Si el usuario cancela o no encuentra el dispositivo, limpiar cache
            if (error.name === 'NotFoundError' || error.code === 'DEVICE_NOT_FOUND') {
                this.logger.warn('Dispositivo guardado no encontrado, limpiando cache');
                this.clearCachedDevice();
            }
            throw error;
        }
    }
    
    /**
     * Cambiar estado y notificar
     */
    setState(newState) {
        const oldState = this.state;
        this.state = newState;
        if (oldState !== newState) {
            logActiveSessionEvent('bluetooth.state.change', {
                from: oldState,
                to: newState,
                deviceName: this.device?.name || null,
                gattConnected: Boolean(this.device?.gatt?.connected),
            });
        }
        this.logger.debug(`Cambio de estado: ${oldState} → ${newState}`);
        this.onStateChange(newState);
    }
    
    /**
     * Escanear y seleccionar dispositivo FTMS
     */
    async scan() {
        const support = checkBluetoothSupport();
        if (!support.supported) {
            const error = new BluetoothError(support.reason, 'NOT_SUPPORTED');
            this.onError(error.getUserMessage());
            throw error;
        }
        
        // El bucle de reintentos no puede conectar por su cuenta mientras el usuario elige en el selector.
        const interruptedReconnect = this.cancelReconnect();
        this.setState(CONNECTION_STATE.SCANNING);
        this.isManualDisconnect = false; // Reset flag
        
        try {
            // Solicitar dispositivo con filtro FTMS
            this.device = await navigator.bluetooth.requestDevice({
                filters: [
                    { services: [FTMS_UUIDS.FITNESS_MACHINE_SERVICE] },
                ],
                optionalServices: [
                    FTMS_UUIDS.DEVICE_INFORMATION_SERVICE,
                    FTMS_UUIDS.BATTERY_SERVICE,
                ],
            });
            
            this.logger.info('Dispositivo seleccionado:', this.device.name);
            
            // Guardar en cache
            this.saveCachedDevice(this.device);
            
            this.attachDeviceDisconnectListener();
            
            // Conectar al dispositivo
            await this.connect();
            
            return this.device;
            
        } catch (error) {
            if (error.name === 'NotFoundError' && interruptedReconnect) {
                // Selector cerrado sin elegir: se sigue esperando al rodillo de antes.
                this.handleDisconnection();
                throw error;
            }
            this.setState(CONNECTION_STATE.DISCONNECTED);
            
            if (error.name === 'NotFoundError') {
                this.logger.info('Búsqueda cancelada por el usuario');
                // No es un error real, solo el usuario canceló
                throw error;
            } else {
                const btError = BluetoothError.fromError(error);
                this.onError(btError.getUserMessage());
                throw btError;
            }
        }
    }
    
    /**
     * Conectar al dispositivo seleccionado.
     * Con `reconnecting` el estado sigue en RECONNECTING (sin pasos intermedios) y un
     * fallo no se notifica: el bucle de reintentos decide cuándo rendirse.
     */
    async connect({ reconnecting = false } = {}) {
        if (!this.device) {
            throw new BluetoothError('No hay dispositivo seleccionado', 'NO_DEVICE');
        }

        // La reconexión limpia los listeners de características; el listener del
        // dispositivo se vuelve a registrar aquí para que siga activo después
        // de una primera desconexión.
        this.attachDeviceDisconnectListener();
        const step = (state) => { if (!reconnecting) this.setState(state); };
        const connectRun = ++this.connectRun;
        // Un intento abandonado por tiempo que despierta tarde no debe pisar al siguiente.
        const assertCurrent = () => {
            if (connectRun !== this.connectRun) throw new BluetoothError('Intento de conexión abandonado', 'ATTEMPT_SUPERSEDED');
        };

        step(CONNECTION_STATE.CONNECTING);

        try {
            // Paso 1: Conectar a GATT server
            step(CONNECTION_STATE.CONNECTING_GATT);
            this.logger.info('Conectando a GATT server...');
            const server = await this.device.gatt.connect();
            assertCurrent();
            this.server = server;

            // Paso 2: Obtener servicio FTMS
            step(CONNECTION_STATE.DISCOVERING_SERVICES);
            this.logger.info('Obteniendo servicio FTMS...');
            this.service = await this.server.getPrimaryService(FTMS_UUIDS.FITNESS_MACHINE_SERVICE);
            
            // Paso 3: Descubrir características
            await this.discoverCharacteristics();
            assertCurrent();
            
            // Validar características críticas
            if (!this.characteristics.indoorBikeData) {
                throw new BluetoothError('El dispositivo no soporta Indoor Bike Data. Característica requerida no encontrada.', 'MISSING_CHARACTERISTIC');
            }
            
            if (!this.characteristics.controlPoint) {
                throw new BluetoothError('El dispositivo no soporta Control Point. No se puede controlar el dispositivo.', 'MISSING_CHARACTERISTIC');
            }
            
            // Paso 4: Iniciar cola de comandos
            this.commandQueue = new CommandQueue(this.characteristics.controlPoint);
            
            // Paso 5: Suscribirse a notificaciones
            step(CONNECTION_STATE.SUBSCRIBING);
            await this.subscribeToNotifications();
            
            // Paso 6: Solicitar control del dispositivo
            await this.commandQueue.requestControl();
            assertCurrent();
            
            // Paso 7: Iniciar entrenamiento para activar el envío de datos
            try {
                await this.commandQueue.start();
                this.logger.info('Entrenamiento iniciado');
            } catch (error) {
                this.logger.warn('No se pudo iniciar el entrenamiento automáticamente:', error);
            }
            assertCurrent();
            
            this.reconnectAttempts = 0;
            this.needsManualReconnect = false;
            this.setState(CONNECTION_STATE.CONNECTED);
            this.armSilenceWatchdog();
            this.onDeviceConnected(this.device.name);

            this.logger.info('Conectado exitosamente a', this.device.name);

        } catch (error) {
            const btError = error instanceof BluetoothError ? error : BluetoothError.fromError(error);
            if (connectRun !== this.connectRun) throw btError;
            // Limpiar recursos en caso de error
            this.cleanup();
            if (reconnecting) throw btError;
            this.setState(CONNECTION_STATE.DISCONNECTED);
            this.onError(btError.getUserMessage());
            throw btError;
        }
    }
    
    /**
     * Descubrir características disponibles
     */
    async discoverCharacteristics() {
        const characteristicsList = [
            { name: 'indoorBikeData', uuid: FTMS_UUIDS.INDOOR_BIKE_DATA, required: true },
            { name: 'controlPoint', uuid: FTMS_UUIDS.FITNESS_MACHINE_CONTROL_POINT, required: true },
            { name: 'status', uuid: FTMS_UUIDS.FITNESS_MACHINE_STATUS, required: false },
            { name: 'feature', uuid: FTMS_UUIDS.FITNESS_MACHINE_FEATURE, required: false },
            { name: 'trainingStatus', uuid: FTMS_UUIDS.TRAINING_STATUS, required: false },
            { name: 'supportedResistance', uuid: FTMS_UUIDS.SUPPORTED_RESISTANCE_LEVEL_RANGE, required: false },
            { name: 'supportedPower', uuid: FTMS_UUIDS.SUPPORTED_POWER_RANGE, required: false },
        ];
        
        const found = [];
        const missing = [];
        
        for (const { name, uuid, required } of characteristicsList) {
            try {
                this.characteristics[name] = await this.service.getCharacteristic(uuid);
                found.push(name);
                this.logger.debug(`Característica ${name} encontrada`);
            } catch (e) {
                if (required) {
                    missing.push(name);
                    this.logger.warn(`Característica requerida ${name} no disponible`);
                } else {
                    this.logger.debug(`Característica opcional ${name} no disponible`);
                }
            }
        }
        
        if (missing.length > 0) {
            throw new BluetoothError(
                `Características requeridas no encontradas: ${missing.join(', ')}`,
                'MISSING_REQUIRED_CHARACTERISTICS'
            );
        }
        
        this.logger.info(`Características encontradas: ${found.join(', ')}`);
        
        // Leer características de capacidades
        if (this.characteristics.feature) {
            try {
                const featureValue = await this.characteristics.feature.readValue();
                this.capabilities = parseFitnessMachineFeature(featureValue);
                this.logger.info('Capacidades del dispositivo:', this.capabilities);
                
                // Verificar si soporta control de resistencia
                if (this.capabilities.resistanceTargetSupported) {
                    this.logger.info('✅ El dispositivo SOPORTA control de resistencia (SET_TARGET_RESISTANCE)');
                } else {
                    this.logger.warn('⚠️ El dispositivo NO soporta control directo de resistencia');
                    this.logger.info('Se usará simulación de pendiente para controlar dificultad');
                }
                
                // Verificar simulación indoor bike
                if (this.capabilities.indoorBikeSimulationSupported) {
                    this.logger.info('✅ El dispositivo SOPORTA simulación indoor bike (pendiente/viento)');
                } else {
                    this.logger.warn('⚠️ El dispositivo NO soporta simulación indoor bike');
                }
            } catch (e) {
                this.logger.warn('No se pudieron leer las capacidades:', e);
            }
        }
        
        // Leer rango de resistencia soportado
        if (this.characteristics.supportedResistance) {
            try {
                const resistanceRangeValue = await this.characteristics.supportedResistance.readValue();
                this.resistanceRange = parseSupportedResistanceRange(resistanceRangeValue);
                this.logger.info('📊 Rango de resistencia soportado:', this.resistanceRange);
                this.logger.info(`   Mínimo: ${this.resistanceRange.minimum}, Máximo: ${this.resistanceRange.maximum}, Incremento: ${this.resistanceRange.increment}`);
            } catch (e) {
                this.logger.warn('No se pudo leer el rango de resistencia:', e);
            }
        }

        if (this.characteristics.supportedPower) {
            try {
                const powerRangeValue = await this.characteristics.supportedPower.readValue();
                this.powerRange = parseSupportedPowerRange(powerRangeValue);
                this.logger.info('Rango de potencia soportado:', this.powerRange);
            } catch (error) {
                this.logger.warn('No se pudo leer el rango de potencia:', error);
            }
        }
    }
    
    /**
     * Suscribirse a notificaciones de datos
     */
    async subscribeToNotifications() {
        // Indoor Bike Data - datos principales
        if (this.characteristics.indoorBikeData) {
            try {
                await this.characteristics.indoorBikeData.startNotifications();
                this.characteristics.indoorBikeData.addEventListener(
                    'characteristicvaluechanged',
                    this.handleIndoorBikeDataBound
                );
                this.logger.info('Suscrito a Indoor Bike Data');
            } catch (e) {
                this.logger.error('Error al suscribirse a Indoor Bike Data:', e);
                throw new BluetoothError('No se pudo suscribir a los datos del dispositivo', 'SUBSCRIPTION_ERROR', e);
            }
        }
        
        // Status del dispositivo
        if (this.characteristics.status) {
            try {
                await this.characteristics.status.startNotifications();
                this.characteristics.status.addEventListener(
                    'characteristicvaluechanged',
                    this.handleStatusChangeBound
                );
                this.logger.debug('Suscrito a Status');
            } catch (e) {
                this.logger.warn('No se pudo suscribir a Status:', e);
            }
        }
        
        // Control Point responses
        if (this.characteristics.controlPoint) {
            try {
                await this.characteristics.controlPoint.startNotifications();
                this.characteristics.controlPoint.addEventListener(
                    'characteristicvaluechanged',
                    this.handleControlPointResponseBound
                );
                this.logger.debug('Suscrito a Control Point');
            } catch (e) {
                this.logger.warn('No se pudo suscribir a Control Point:', e);
            }
        }
    }
    
    /**
     * Manejar datos del Indoor Bike Data con debounce
     */
    handleIndoorBikeData(event) {
        // Validar que el evento y los datos sean válidos
        const dataView = event?.target?.value;
        if (!event || !event.target || !dataView) {
            this.logger.warn('Evento de datos inválido recibido');
            return;
        }
        
        // Validar tamaño mínimo de datos
        if (dataView.byteLength < 2) {
            this.logger.warn('Datos recibidos demasiado cortos:', dataView.byteLength, 'bytes');
            return;
        }
        
        const now = Date.now();
        this.lastFrameAt = now;
        this.armSilenceWatchdog();
        const flags = dataView.getUint16(0, true);
        const rawFrame = {
            ...dataViewToDiagnosticFrame(dataView, now),
            flags,
            flagsHex: `0x${flags.toString(16).padStart(4, '0')}`,
        };
        appendBounded(this.diagnosticFrames.indoorBikeData, rawFrame);

        // Diagnosis receives each original notification before UI throttling/merging.
        const parsed = parseIndoorBikeData(dataView);
        const diagnosticData = { ...parsed, rawFtms: rawFrame };
        // El D100 no tiene sensor en la biela: su "cadencia" sale de la velocidad del volante y depende
        // de la marcha. El factor del usuario (Ajustes / Prueba de resistencia) la lleva a la cadencia real.
        if (Number.isFinite(parsed.cadence)) {
            diagnosticData.cadenceRaw = parsed.cadence;
            diagnosticData.cadence = Math.round(parsed.cadence * this.getCadenceScale());
        }
        for (const observer of this.telemetryObservers) {
            try { observer(diagnosticData); }
            catch (error) { this.logger.warn('Error del observador de diagnóstico', error); }
        }

        // Debounce de la UI, sin perder paquetes en el registro de diagnóstico.
        if (now - this.lastDataTimestamp < this.dataDebounceMs) {
            return;
        }
        this.lastDataTimestamp = now;

        // Logger de cambios de flags (D100: 0x40 solo potencia, 0x42 potencia+cadencia al pedalear fuerte)
        if (this.lastIndoorBikeFlags !== null && this.lastIndoorBikeFlags !== flags) {
            this.logger.info(
                `FTMS flags cambiaron: 0x${this.lastIndoorBikeFlags.toString(16).padStart(4, '0')} → 0x${flags.toString(16).padStart(4, '0')}`
            );
        }
        this.lastIndoorBikeFlags = flags;
        
        // Logs de depuración detallados (solo en modo debug)
        if (LOG_LEVEL <= LOG_LEVELS.DEBUG) {
            const bytes = [];
            for (let i = 0; i < Math.min(dataView.byteLength, 20); i++) {
                bytes.push(dataView.getUint8(i).toString(16).padStart(2, '0'));
            }
            this.logger.debug(`Datos recibidos (${dataView.byteLength} bytes):`, bytes.join(' '), `| Flags: 0x${flags.toString(16)}`);
            if (dataView.byteLength >= 6) {
                debugRawBytes(dataView);
            }
        }
        
        try {
            const data = diagnosticData;
            data.rawFtms = rawFrame;
            
            // Validar datos parseados
            if (typeof data.power !== 'number' || isNaN(data.power)) {
                this.logger.warn('Datos de potencia inválidos:', data);
                return;
            }
            
            if (LOG_LEVEL <= LOG_LEVELS.DEBUG) {
                this.logger.debug('Datos parseados:', {
                    power: data.power,
                    cadence: data.cadence,
                    speed: data.speed,
                    resistance: data.resistance,
                    distance: data.distance,
                });
            }
            
            this.onDataReceived(data);
        } catch (error) {
            this.logger.error('Error al parsear datos:', error);
        }
    }
    
    /**
     * Manejar cambios de estado
     */
    getCadenceScale() {
        const now = Date.now();
        if (!this.cadenceScaleCache || now - this.cadenceScaleCache.at > 2000) {
            const scale = Number(loadSettings().trainer?.cadenceScale);
            this.cadenceScaleCache = { at: now, value: scale > 0.2 && scale < 3 ? scale : 1 };
        }
        return this.cadenceScaleCache.value;
    }

    subscribeTelemetry(observer) {
        this.telemetryObservers.add(observer);
        return () => this.telemetryObservers.delete(observer);
    }

    handleStatusChange(event) {
        if (!event || !event.target || !event.target.value) {
            this.logger.warn('Evento de status inválido');
            return;
        }
        
        const dataView = event.target.value;
        if (dataView.byteLength < 1) {
            return;
        }
        
        const opCode = dataView.getUint8(0);
        appendBounded(this.diagnosticFrames.status, {
            ...dataViewToDiagnosticFrame(dataView),
            opCode,
        });
        this.logger.debug('Status change:', opCode);
    }
    
    /**
     * Manejar respuestas del Control Point
     */
    handleControlPointResponse(event) {
        if (!event || !event.target || !event.target.value) {
            this.logger.warn('Evento de Control Point inválido');
            return;
        }
        
        const dataView = event.target.value;
        appendBounded(this.diagnosticFrames.controlPoint, {
            ...dataViewToDiagnosticFrame(dataView),
            responseCode: dataView.byteLength > 0 ? dataView.getUint8(0) : null,
            requestOpCode: dataView.byteLength > 1 ? dataView.getUint8(1) : null,
            resultCode: dataView.byteLength > 2 ? dataView.getUint8(2) : null,
        });

        if (this.commandQueue) {
            this.commandQueue.handleResponse(dataView);
        }
    }

    getDiagnosticLog() {
        return {
            indoorBikeData: this.diagnosticFrames.indoorBikeData.map((frame) => ({ ...frame })),
            status: this.diagnosticFrames.status.map((frame) => ({ ...frame })),
            controlPoint: this.diagnosticFrames.controlPoint.map((frame) => ({ ...frame })),
        };
    }
    
    /**
     * Manejar desconexión: reintenta con el mismo dispositivo y espera creciente.
     * No se rinde (el rodillo vuelve cuando se enciende o se acerca el ordenador); tras unos
     * intentos marca `needsManualReconnect` para que la UI ofrezca un botón.
     */
    async handleDisconnection() {
        logActiveSessionEvent('bluetooth.disconnected', {
            deviceName: this.device?.name || null,
            manual: this.isManualDisconnect,
            reconnectAttempts: this.reconnectAttempts,
        });
        this.logger.warn('Dispositivo desconectado');
        
        // No reconectar si fue desconexión manual
        if (this.isManualDisconnect) {
            this.logger.info('Desconexión manual, no se intentará reconectar');
            this.setState(CONNECTION_STATE.DISCONNECTED);
            this.onDeviceDisconnected();
            this.cleanup();
            return;
        }
        
        // Un intento fallido o cancelado también dispara el evento: el bucle ya está en marcha.
        // Si lo que se cae es una conexión viva (p. ej. tras el botón manual), empieza un bucle nuevo.
        if ((this.reconnecting && this.state !== CONNECTION_STATE.CONNECTED) || !this.device) return;

        // Limpiar recursos antes de reconectar
        this.cleanup();
        // Cada bucle tiene su turno: uno antiguo que despierta tarde ya no actúa.
        const run = ++this.reconnectRun;
        this.reconnecting = true;
        this.reconnectAttempts = 0;
        this.setState(CONNECTION_STATE.RECONNECTING);
        const device = this.device;
        const superseded = () => run !== this.reconnectRun || this.isManualDisconnect || this.device !== device || this.state === CONNECTION_STATE.CONNECTED;
        const cancelAttempt = () => {
            if (run !== this.reconnectRun || this.state === CONNECTION_STATE.CONNECTED) return;
            try { device.gatt?.disconnect(); } catch { /* nada que cancelar */ }
        };
        let reconnected = false;

        try {
            // Mismo BluetoothDevice: gatt.connect() no necesita gesto del usuario.
            reconnected = await reconnectWithBackoff({
                connect: () => this.connect({ reconnecting: true }),
                shouldStop: superseded,
                delays: this.reconnectDelays,
                forever: true,
                attemptTimeoutMs: TRAINER_ATTEMPT_TIMEOUT_MS,
                wait: this.retryWait.wait,
                onAttempt: (attempt) => {
                    this.reconnectAttempts = attempt;
                    this.logger.info(`Intento de reconexión ${attempt}`);
                    logActiveSessionEvent('bluetooth.reconnect.attempt', { attempt });
                },
                onFailure: (attempt, error) => {
                    this.logger.warn(`Intento de reconexión ${attempt} fallido:`, error?.message || error);
                    cancelAttempt();
                    if (attempt === MANUAL_RECONNECT_AFTER_ATTEMPTS) {
                        this.needsManualReconnect = true;
                        this.setState(CONNECTION_STATE.RECONNECTING);
                    }
                },
                onAttemptTimeout: cancelAttempt,
            });
        } finally {
            if (run === this.reconnectRun) this.reconnecting = false;
        }

        // Si no reconectó es que otra pantalla conectó o el usuario desconectó: nada más que hacer.
        if (reconnected) logActiveSessionEvent('bluetooth.reconnected', { attempts: this.reconnectAttempts });
    }

    /** Detiene el bucle y suelta el intento en curso. Devuelve true si había uno. */
    cancelReconnect() {
        if (!this.reconnecting) return false;
        this.reconnectRun++;
        this.connectRun++;
        this.reconnecting = false;
        this.needsManualReconnect = false;
        // Sin el listener: soltar el intento no es una desconexión nueva.
        this.removeDeviceDisconnectListener();
        this.cleanup();
        try { this.device?.gatt?.disconnect(); } catch { /* nada que cancelar */ }
        return true;
    }

    /** Reintenta ya si hay una espera en curso (al volver a la pestaña). */
    retryNow() {
        this.retryWait.skip();
    }

    armSilenceWatchdog() {
        clearTimeout(this.silenceTimer);
        this.silenceTimer = setTimeout(() => this.handleSilence(), this.silenceTimeoutMs);
    }

    /**
     * Conectado pero mudo. Puede ser un corte sin aviso o un rodillo que calla al dejar de pedalear:
     * solo se reconecta si tampoco contesta a una lectura.
     */
    async handleSilence() {
        if (this.state !== CONNECTION_STATE.CONNECTED) return;
        const { device, connectRun, lastFrameAt } = this;
        const alive = await this.isLinkAlive();
        // Mientras se preguntaba han llegado datos, ha reconectado o lo ha desconectado el usuario.
        if (this.state !== CONNECTION_STATE.CONNECTED || connectRun !== this.connectRun || lastFrameAt !== this.lastFrameAt) return;
        if (alive) {
            this.armSilenceWatchdog();
            return;
        }
        this.logger.warn('El rodillo no responde, se fuerza la reconexión');
        logActiveSessionEvent('bluetooth.silent', { timeoutMs: this.silenceTimeoutMs });
        this.handleDisconnection();
        try { device?.gatt?.disconnect(); } catch { /* el bucle ya está en marcha */ }
    }

    async isLinkAlive() {
        if (this.device?.gatt?.connected === false) return false;
        // Sin una característica que ya se haya podido leer no hay forma de saberlo: se da por vivo.
        const probe = this.capabilities && this.characteristics.feature;
        if (!probe) return true;
        for (let attempt = 0; attempt < 2; attempt++) {
            // El segundo intento cubre una lectura que coincide con un comando en curso.
            if (attempt) await new Promise((resolve) => setTimeout(resolve, this.probeRetryMs));
            try {
                await withTimeout(probe.readValue(), PROBE_TIMEOUT_MS);
                return true;
            } catch { /* se reintenta una vez */ }
        }
        return false;
    }

    /**
     * Reconexión pedida por el usuario (botón) con el mismo dispositivo, sin selector.
     * Si no hay dispositivo, abre el selector (necesita el gesto del clic).
     */
    async reconnect() {
        if (!this.device) return this.scan();
        this.isManualDisconnect = false;
        await this.connect({ reconnecting: this.reconnecting });
        return this.device;
    }

    attachDeviceDisconnectListener() {
        if (!this.device?.addEventListener) return;
        this.device.removeEventListener?.('gattserverdisconnected', this.handleDeviceDisconnectedBound);
        this.device.addEventListener('gattserverdisconnected', this.handleDeviceDisconnectedBound);
    }

    removeDeviceDisconnectListener() {
        this.device?.removeEventListener?.('gattserverdisconnected', this.handleDeviceDisconnectedBound);
    }
    
    /**
     * Desconectar manualmente
     */
    disconnect() {
        this.logger.info('Desconexión manual iniciada');
        this.isManualDisconnect = true; // Detiene la reconexión automática
        this.needsManualReconnect = false;
        this.reconnectRun++;
        this.connectRun++;
        this.reconnecting = false;
        
        // Remover listeners antes de desconectar
        this.removeEventListeners();
        
        if (this.device && this.device.gatt && this.device.gatt.connected) {
            try {
                this.device.gatt.disconnect();
            } catch (e) {
                this.logger.warn('Error al desconectar GATT:', e);
            }
        }
        
        this.cleanup();
        this.setState(CONNECTION_STATE.DISCONNECTED);
        this.onDeviceDisconnected();
    }
    
    /**
     * Remover event listeners
     */
    removeEventListeners() {
        this.removeDeviceDisconnectListener();
        if (this.characteristics.indoorBikeData) {
            try {
                this.characteristics.indoorBikeData.removeEventListener('characteristicvaluechanged', this.handleIndoorBikeDataBound);
            } catch (e) {
                this.logger.debug('Error al remover listener de indoorBikeData:', e);
            }
        }
        
        if (this.characteristics.status) {
            try {
                this.characteristics.status.removeEventListener('characteristicvaluechanged', this.handleStatusChangeBound);
            } catch (e) {
                this.logger.debug('Error al remover listener de status:', e);
            }
        }
        
        if (this.characteristics.controlPoint) {
            try {
                this.characteristics.controlPoint.removeEventListener('characteristicvaluechanged', this.handleControlPointResponseBound);
            } catch (e) {
                this.logger.debug('Error al remover listener de controlPoint:', e);
            }
        }
    }
    
    /**
     * Limpiar referencias
     */
    cleanup() {
        clearTimeout(this.silenceTimer);
        this.lastIndoorBikeFlags = null;
        this.removeEventListeners();
        this.server = null;
        this.service = null;
        this.characteristics = {};
        this.commandQueue = null;
    }
    
    /**
     * Establecer resistencia (0-100%)
     * El valor se mapea automáticamente al rango soportado por el dispositivo
     */
    async setResistance(level) {
        if (!this.commandQueue) {
            throw new Error('No hay conexión activa');
        }
        
        // Mapear el valor 0-100% al rango real del dispositivo si está disponible
        let mappedLevel = level;
        if (this.resistanceRange) {
            const { minimum, maximum } = this.resistanceRange;
            // Mapear 0-100% al rango real del dispositivo
            mappedLevel = minimum + (level / 100) * (maximum - minimum);
            this.logger.debug(`Resistencia: ${level}% → ${mappedLevel.toFixed(1)} (rango: ${minimum}-${maximum})`);
        }
        
        return this.commandQueue.setTargetResistance(mappedLevel, this.resistanceRange);
    }
    
    /**
     * Establecer potencia objetivo (modo ERG)
     */
    async setTargetPower(watts) {
        if (!this.commandQueue) {
            throw new Error('No hay conexión activa');
        }
        return this.commandQueue.setTargetPower(watts);
    }
    
    /**
     * Iniciar entrenamiento
     */
    async startTraining() {
        if (!this.commandQueue) {
            throw new Error('No hay conexión activa');
        }
        return this.commandQueue.start();
    }
    
    /**
     * Pausar entrenamiento
     */
    async stopTraining() {
        if (!this.commandQueue) {
            throw new Error('No hay conexión activa');
        }
        return this.commandQueue.stop();
    }
    
    /**
     * Reiniciar métricas
     */
    async reset() {
        if (!this.commandQueue) {
            throw new Error('No hay conexión activa');
        }
        return this.commandQueue.reset();
    }
    
    /**
     * Establecer simulación indoor bike (pendiente, viento, etc.)
     */
    async setSimulationParameters(windSpeed, grade, crr, cw) {
        if (!this.commandQueue) {
            throw new Error('No hay conexión activa');
        }
        return this.commandQueue.setIndoorBikeSimulation(windSpeed, grade, crr, cw);
    }
}
