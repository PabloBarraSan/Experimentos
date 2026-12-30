/**
 * AmbientAudio - Sonido ambiente del ride, sintetizado con Web Audio (sin archivos)
 *
 * Capas:
 * - Viento: ruido filtrado que sube de volumen y se vuelve más agudo con la velocidad.
 * - Rodadura: rumor grave proporcional a la velocidad (más áspero en tierra).
 * - Rueda libre: el «tic-tic» de los trinquetes al dejar de pedalear, al ritmo de la rueda.
 * - Transmisión: zumbido suave de la cadena mientras se pedalea.
 * - Entorno: según el paisaje (pájaros, viento de alta montaña, chicharras, cencerros lejanos).
 * - Público: murmullo, palmas y cencerros que el juego sube en las subidas, en los récords o en meta.
 *
 * El navegador solo deja arrancar audio tras un gesto del usuario: start() debe llamarse desde un clic
 * (o tras uno). update() se llama cada frame con el estado del ciclista.
 */

const WHEEL_CIRCUMFERENCE = 2.1; // m
const FREEWHEEL_PAWLS = 36; // clics por vuelta de rueda (buje de 36 dientes)
const MAX_CLICK_RATE = 140; // clics/s: por encima suena como un zumbido y se deja de programar uno a uno
const SCHEDULE_AHEAD = 0.12; // s de audio programado por adelantado
const SMOOTH = 0.15; // s de suavizado de los cambios de volumen

// Volúmenes máximos de cada capa (antes del volumen general).
const LEVELS = { wind: 0.5, rolling: 0.35, freewheel: 0.22, chain: 0.06, birds: 0.08, crowd: 0.35, claps: 0.5, bells: 0.05, cicadas: 0.035 };
const DUCKED = 0.35; // parte del volumen que queda mientras habla la voz

// Por paisaje (clave de LANDSCAPES): viento que se oye aun parado, pájaros (0 = ninguno), chicharras y cencerros lejanos.
const PLACES = {
    default: { wind: 0, birds: 1 },
    mist: { wind: 0.02, birds: 0.6 },
    north: { wind: 0.12, birds: 0 },
    autumn: { wind: 0.05, birds: 0.7 },
    alpine: { wind: 0.08, birds: 0.25, bells: true },
    olive: { wind: 0, birds: 0.4, cicadas: 1 },
};

function noiseBuffer(context, seconds, brown = false) {
    const length = Math.floor(context.sampleRate * seconds);
    const buffer = context.createBuffer(1, length, context.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < length; i += 1) {
        const white = Math.random() * 2 - 1;
        // Ruido marrón: integra el blanco (más grave, como rodadura o viento lejano).
        last = brown ? (last + 0.02 * white) / 1.02 : white;
        data[i] = brown ? last * 3.5 : white;
    }
    return buffer;
}

function clickBuffer(context) {
    const length = Math.floor(context.sampleRate * 0.006);
    const buffer = context.createBuffer(1, length, context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
        const decay = Math.exp(-i / (length * 0.18));
        data[i] = (Math.random() * 2 - 1) * decay;
    }
    return buffer;
}

export function createAmbientAudio() {
    const AudioCtor = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
    let context = null;
    let master = null;
    let nodes = null;
    let volume = 0.7;
    let enabled = true;
    let nextClick = 0;
    let nextBird = 0;
    let nextClap = 0;
    let nextBell = 0;
    let ducked = false;
    let place = PLACES.default;
    const masterLevel = () => (enabled ? volume * (ducked ? DUCKED : 1) : 0);
    const state = { speed: 0, cadence: 0, surface: 'asphalt', crowd: 0 };

    function loop(buffer, destination) {
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        source.connect(destination);
        source.start();
        return source;
    }

    function gainNode(value = 0) {
        const gain = context.createGain();
        gain.gain.value = value;
        gain.connect(master);
        return gain;
    }

    function build() {
        context = new AudioCtor();
        master = context.createGain();
        master.gain.value = masterLevel();
        master.connect(context.destination);
        const white = noiseBuffer(context, 2);
        const brown = noiseBuffer(context, 2, true);

        const wind = gainNode();
        const windFilter = context.createBiquadFilter();
        windFilter.type = 'lowpass';
        windFilter.frequency.value = 400;
        windFilter.Q.value = 0.7;
        windFilter.connect(wind);
        loop(white, windFilter);

        const rolling = gainNode();
        const rollingFilter = context.createBiquadFilter();
        rollingFilter.type = 'lowpass';
        rollingFilter.frequency.value = 220;
        rollingFilter.connect(rolling);
        loop(brown, rollingFilter);
        // Grava: crujido agudo que solo suena en tierra.
        const gravel = gainNode();
        const gravelFilter = context.createBiquadFilter();
        gravelFilter.type = 'bandpass';
        gravelFilter.frequency.value = 2400;
        gravelFilter.Q.value = 0.8;
        gravelFilter.connect(gravel);
        loop(white, gravelFilter);

        const chain = gainNode();
        const chainFilter = context.createBiquadFilter();
        chainFilter.type = 'bandpass';
        chainFilter.frequency.value = 1800;
        chainFilter.Q.value = 3;
        chainFilter.connect(chain);
        loop(white, chainFilter);

        // Público: ruido de banda media modulado lentamente (murmullo con oleadas).
        const crowd = gainNode();
        const crowdFilter = context.createBiquadFilter();
        crowdFilter.type = 'bandpass';
        crowdFilter.frequency.value = 900;
        crowdFilter.Q.value = 0.6;
        const crowdSwell = context.createGain();
        crowdSwell.gain.value = 0.7;
        const swell = context.createOscillator();
        swell.frequency.value = 0.35;
        const swellDepth = context.createGain();
        swellDepth.gain.value = 0.3;
        swell.connect(swellDepth).connect(crowdSwell.gain);
        swell.start();
        crowdFilter.connect(crowdSwell).connect(crowd);
        loop(white, crowdFilter);

        const freewheel = gainNode(LEVELS.freewheel);
        const freewheelFilter = context.createBiquadFilter();
        freewheelFilter.type = 'highpass';
        freewheelFilter.frequency.value = 2500;
        freewheelFilter.connect(freewheel);

        // Palmas: los mismos golpes cortos de la rueda libre, más graves y repartidos al azar.
        const claps = gainNode(LEVELS.claps);
        const clapFilter = context.createBiquadFilter();
        clapFilter.type = 'bandpass';
        clapFilter.frequency.value = 1300;
        clapFilter.Q.value = 0.9;
        clapFilter.connect(claps);

        // Chicharras: ruido muy agudo que vibra unas 18 veces por segundo.
        const cicadas = gainNode();
        const cicadaFilter = context.createBiquadFilter();
        cicadaFilter.type = 'bandpass';
        cicadaFilter.frequency.value = 5200;
        cicadaFilter.Q.value = 6;
        const buzz = context.createGain();
        buzz.gain.value = 0.5;
        const buzzer = context.createOscillator();
        buzzer.frequency.value = 18;
        const buzzDepth = context.createGain();
        buzzDepth.gain.value = 0.5;
        buzzer.connect(buzzDepth).connect(buzz.gain);
        buzzer.start();
        cicadaFilter.connect(buzz).connect(cicadas);
        loop(white, cicadaFilter);

        const bells = gainNode(LEVELS.bells);
        const birds = gainNode(LEVELS.birds);
        nodes = { claps: clapFilter, cicadas, bells, wind, windFilter, rolling, gravel, chain, chainFilter, crowd, freewheel: freewheelFilter, birds, click: clickBuffer(context) };
    }

    function ramp(param, value) {
        param.setTargetAtTime(value, context.currentTime, SMOOTH);
    }

    // Rueda libre: clics programados con antelación al ritmo de la rueda (solo sin pedalear y en marcha).
    function scheduleFreewheel(coasting) {
        const rate = (state.speed / WHEEL_CIRCUMFERENCE) * FREEWHEEL_PAWLS;
        if (!coasting || rate < 2) {
            nextClick = context.currentTime;
            return;
        }
        const interval = 1 / Math.min(rate, MAX_CLICK_RATE);
        if (nextClick < context.currentTime) nextClick = context.currentTime;
        while (nextClick < context.currentTime + SCHEDULE_AHEAD) {
            const source = context.createBufferSource();
            source.buffer = nodes.click;
            source.playbackRate.value = 0.9 + Math.random() * 0.2;
            source.connect(nodes.freewheel);
            source.start(nextClick);
            nextClick += interval;
        }
    }

    // Palmas del público: más seguidas cuanto más cerca.
    function scheduleClaps(crowd) {
        if (crowd < 0.2) {
            nextClap = context.currentTime;
            return;
        }
        if (nextClap < context.currentTime) nextClap = context.currentTime;
        while (nextClap < context.currentTime + SCHEDULE_AHEAD) {
            const source = context.createBufferSource();
            const level = context.createGain();
            source.buffer = nodes.click;
            source.playbackRate.value = 0.25 + Math.random() * 0.2;
            level.gain.value = crowd * (0.3 + Math.random() * 0.7);
            source.connect(level).connect(nodes.claps);
            source.start(nextClap);
            nextClap += (0.4 + Math.random() * 1.2) / (6 + crowd * 24);
        }
    }

    // Cencerro: el público los agita en tandas; en la alta montaña suena alguno suelto a lo lejos.
    function scheduleBells(crowd) {
        const cheering = crowd >= 0.35;
        if ((!cheering && !place.bells) || context.currentTime < nextBell) return;
        const strokes = cheering ? 5 : 2;
        const pitch = 0.85 + Math.random() * 0.35;
        for (let i = 0; i < strokes; i += 1) {
            const at = context.currentTime + 0.02 + i * (0.17 + Math.random() * 0.03);
            for (const frequency of [587, 845]) {
                const oscillator = context.createOscillator();
                const envelope = context.createGain();
                oscillator.type = 'triangle';
                oscillator.frequency.value = frequency * pitch;
                envelope.gain.setValueAtTime(cheering ? crowd : 0.3, at);
                envelope.gain.exponentialRampToValueAtTime(0.001, at + 0.22);
                oscillator.connect(envelope).connect(nodes.bells);
                oscillator.start(at);
                oscillator.stop(at + 0.24);
            }
        }
        nextBell = context.currentTime + (cheering ? 1.4 + Math.random() * 1.6 : 6 + Math.random() * 10);
    }

    // Pájaro: dos o tres trinos cortos (barridos de seno) a intervalos aleatorios.
    function scheduleBirds() {
        if (!place.birds || context.currentTime < nextBird) return;
        const start = context.currentTime + 0.05;
        const notes = 2 + Math.floor(Math.random() * 3);
        const base = 2600 + Math.random() * 1800;
        for (let i = 0; i < notes; i += 1) {
            const at = start + i * (0.09 + Math.random() * 0.05);
            const oscillator = context.createOscillator();
            const envelope = context.createGain();
            oscillator.type = 'sine';
            oscillator.frequency.setValueAtTime(base, at);
            oscillator.frequency.exponentialRampToValueAtTime(base * (1.2 + Math.random() * 0.4), at + 0.07);
            envelope.gain.setValueAtTime(0, at);
            envelope.gain.linearRampToValueAtTime(1, at + 0.01);
            envelope.gain.exponentialRampToValueAtTime(0.001, at + 0.08);
            oscillator.connect(envelope).connect(nodes.birds);
            oscillator.start(at);
            oscillator.stop(at + 0.1);
        }
        nextBird = context.currentTime + (3 + Math.random() * 9) / place.birds;
    }

    return {
        /** Arranca (o reanuda) el audio. Llamar tras un gesto del usuario. */
        start() {
            if (!AudioCtor) return;
            if (!context) build();
            if (context.state === 'suspended') context.resume().catch(() => {});
        },

        /**
         * @param {{ speed?: number, cadence?: number, surface?: 'asphalt'|'gravel', crowd?: number }} next
         *   speed en m/s, cadence en rpm, crowd 0..1 (público en subidas, sprint o meta)
         */
        update(next = {}) {
            Object.assign(state, next);
            if (!context || context.state !== 'running') return;
            const speed = Math.max(0, state.speed || 0);
            const kmh = speed * 3.6;
            const moving = Math.min(1, kmh / 8);
            const coasting = (state.cadence || 0) <= 0 && kmh > 3;
            ramp(nodes.wind.gain, Math.max(place.wind, LEVELS.wind * Math.min(1, (kmh / 55) ** 2)));
            ramp(nodes.windFilter.frequency, 250 + kmh * 28);
            ramp(nodes.rolling.gain, LEVELS.rolling * moving * Math.min(1, 0.35 + kmh / 50));
            ramp(nodes.gravel.gain, state.surface === 'gravel' ? 0.12 * moving : 0);
            ramp(nodes.chain.gain, coasting || kmh < 2 ? 0 : LEVELS.chain * Math.min(1, (state.cadence || 0) / 90));
            ramp(nodes.chainFilter.frequency, 1200 + (state.cadence || 0) * 8);
            const crowd = Math.max(0, Math.min(1, state.crowd || 0));
            ramp(nodes.crowd.gain, LEVELS.crowd * crowd);
            ramp(nodes.cicadas.gain, LEVELS.cicadas * (place.cicadas || 0));
            scheduleClaps(crowd);
            scheduleBells(crowd);
            scheduleFreewheel(coasting);
            scheduleBirds();
        },

        setVolume(value) {
            volume = Math.max(0, Math.min(1, value));
            if (master) ramp(master.gain, masterLevel());
        },

        setEnabled(value) {
            enabled = Boolean(value);
            if (master) ramp(master.gain, masterLevel());
        },

        /** Paisaje que se oye: clave de LANDSCAPES. */
        setPlace(id) {
            place = PLACES[id] || PLACES.default;
        },

        /** Baja el ambiente mientras habla la voz. */
        duck(value) {
            ducked = Boolean(value);
            if (context) ramp(master.gain, masterLevel());
        },

        /** Silencia y libera el contexto de audio (al salir de la vista). */
        stop() {
            if (!context) return;
            context.close().catch(() => {});
            context = null;
            master = null;
            nodes = null;
        },
    };
}
