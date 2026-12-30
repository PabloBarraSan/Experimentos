import { colors, typography } from '../utils/theme.js';
import { createElement, div } from '../utils/dom.js';
import { BLOCK_TYPES, expandBlocks } from '../workouts/model.js';
import { TARGET_MARGIN } from './hudFocus.js';

// Bloques que cuentan como "vuelta" de trabajo (los demás solo se registran).
const WORK_TYPES = new Set([BLOCK_TYPES.INTERVAL, BLOCK_TYPES.STEADY, BLOCK_TYPES.RAMP]);

// Intensidad del bloque en % del FTP: los objetivos en vatios absolutos se pasan a % y los libres (tests) cuentan como 100 %.
function blockPercent(block, ftp = 0) {
    const toPercent = (value) => (block.targetType === 'power_absolute' ? (ftp > 0 ? (Number(value) / ftp) * 100 : 70) : Number(value) || 0);
    if (block.targetType === 'free') return { start: 100, end: 100, mean: 100 };
    const start = toPercent(block.targetValue);
    const end = block.targetValueEnd != null && block.type === BLOCK_TYPES.RAMP ? toPercent(block.targetValueEnd) : start;
    return { start, end, mean: (start + end) / 2 };
}

export function targetWatts(block, ftp) {
    if (block.targetType && block.targetType !== 'power_ftp') {
        return block.targetType === 'power_absolute' ? Math.round(block.targetValue) : null;
    }
    return Math.round((blockPercent(block, ftp).mean / 100) * ftp);
}

export function describeLap(block) {
    if (block.type === BLOCK_TYPES.INTERVAL && block.repeat > 1) {
        return `SERIE ${(block.repeatIndex ?? 0) + 1}/${block.repeat}`;
    }
    return String(block.name || 'TRAMO').toUpperCase();
}

// Registra la potencia media y el tiempo en zona de cada bloque (vuelta).
export class LapTracker {
    constructor() {
        this.laps = [];
        this.current = null;
    }

    start(block, index) {
        const finished = this.close();
        this.current = {
            index,
            block,
            label: describeLap(block),
            work: WORK_TYPES.has(block.type),
            powers: 0,
            samples: 0,
            zoneSamples: 0,
            zoneCounted: 0,
            targetSum: 0,
            seconds: 0,
        };
        return finished;
    }

    sample(power, targetPower, blockElapsed) {
        const lap = this.current;
        if (!lap || !Number.isFinite(power)) return;
        lap.powers += power;
        lap.targetSum += targetPower || 0;
        lap.samples += 1;
        // Los primeros segundos son transición: no penalizan el tiempo en zona.
        if (targetPower > 0 && blockElapsed > 8) {
            lap.zoneCounted += 1;
            if (Math.abs(power - targetPower) <= targetPower * TARGET_MARGIN) lap.zoneSamples += 1;
        }
    }

    average() {
        const lap = this.current;
        if (!lap?.samples) return null;
        return { power: lap.powers / lap.samples, target: lap.targetSum / lap.samples };
    }

    close() {
        const lap = this.current;
        this.current = null;
        if (!lap || lap.samples < 3) return null;
        const summary = {
            index: lap.index,
            label: lap.label,
            name: lap.block.name,
            type: lap.block.type,
            work: lap.work,
            avgPower: Math.round(lap.powers / lap.samples),
            avgTarget: Math.round(lap.targetSum / lap.samples),
            zonePercent: lap.zoneCounted ? Math.round((lap.zoneSamples / lap.zoneCounted) * 100) : null,
            duration: lap.samples,
        };
        summary.percent = summary.avgTarget ? Math.round((summary.avgPower / summary.avgTarget) * 100) : null;
        this.laps.push(summary);
        return summary;
    }
}

// Perfil del entrenamiento (estilo TrainerRoad/Zwift): hecho, en curso y pendiente.
export function createWorkoutStrip({ workout, ftp, totalDuration, blocks: expandedBlocks = null }) {
    // `blocks` ya expandidos (p. ej. tras alargar un bloque); si no, se expanden los del workout.
    const blocks = expandedBlocks || expandBlocks(workout.blocks || []);
    const strip = div({ className: 'hud-strip' });
    // Las alturas se escalan al bloque más duro (un test de FTP puede pasar del 130 %).
    const maxPercent = Math.max(130, ...blocks.map((block) => blockPercent(block, ftp).mean));
    const segments = blocks.map((block) => {
        const { start, end } = blockPercent(block, ftp);
        const top = Math.max(start, end);
        const height = Math.max(14, Math.min(100, (top / maxPercent) * 100));
        const startHeight = Math.max(14, Math.min(100, (start / maxPercent) * 100));
        const endHeight = Math.max(14, Math.min(100, (end / maxPercent) * 100));
        const el = div({
            className: 'hud-seg',
            styles: {
                flex: `${block.duration} 0 0`,
                height: `${height}%`,
                clipPath: start !== end
                    ? `polygon(0 ${100 - (startHeight / height) * 100}%, 100% ${100 - (endHeight / height) * 100}%, 100% 100%, 0 100%)`
                    : 'none',
            },
        });
        strip.appendChild(el);
        return el;
    });
    const cursor = div({ className: 'hud-cursor', styles: { left: '0%' } });
    strip.appendChild(cursor);

    const element = div({
        className: 'hud-panel hud-workout',
        styles: { '--hud-delay': '0.15s' },
        children: [strip],
    });

    return {
        element,
        setBlock(_block, index) {
            segments.forEach((segment, position) => {
                segment.classList.toggle('is-active', position === index);
                segment.classList.toggle('is-done', position < index);
            });
        },
        setProgress(elapsed) {
            cursor.style.left = `${Math.max(0, Math.min(100, (elapsed / totalDuration) * 100))}%`;
        },
    };
}

const ORDINAL = (n) => `${n}º`;

// Clasificación del pelotón: chip compacto y lista completa en modo "Completa".
export function createRacePanel() {
    const rank = createElement('div', { className: 'hud-num hud-num--lg' });
    const total = createElement('span', { className: 'hud-label' });
    const rival = createElement('div', { className: 'hud-sub', styles: { marginTop: '5px', fontWeight: 700 } });
    const list = div({ styles: { display: 'grid', gap: '4px', marginTop: '9px', paddingTop: '8px', borderTop: '1px solid rgba(255,255,255,.08)' } });
    const element = div({
        className: 'hud-panel hud-race',
        styles: { position: 'absolute', left: '18px', top: '64px', '--hud-delay': '0.25s' },
        children: [div({ className: 'hud-race__rank', children: [rank, total] }), rival, list],
    });
    let showList = false;
    let lastKey = '';
    return {
        element,
        setMode(mode) {
            showList = mode === 'full';
            list.style.display = showList ? 'grid' : 'none';
            element.style.opacity = mode === 'hidden' ? '0' : '1';
            lastKey = '';
        },
        setEnabled(enabled) {
            element.style.display = enabled ? 'block' : 'none';
        },
        update(status) {
            if (!status?.entries?.length) return;
            const key = status.entries.map((entry) => `${entry.name}${Math.round(entry.gap)}`).join('|');
            if (key === lastKey) return;
            lastKey = key;
            rank.textContent = ORDINAL(status.rank);
            total.textContent = `de ${status.total}`;
            const index = status.rank - 1;
            const ahead = status.entries[index - 1];
            const behind = status.entries[index + 1];
            rival.textContent = ahead
                ? `▲ ${ahead.name} ${Math.round(ahead.gap)} m`
                : behind ? `▼ ${behind.name} ${Math.round(-behind.gap)} m` : 'En cabeza';
            rival.style.color = ahead ? '#ffd379' : '#63e0b5';
            if (!showList) return;
            list.replaceChildren(...status.entries.map((entry, position) => div({
                className: `hud-race__row${entry.isPlayer ? ' is-you' : ''}`,
                children: [
                    createElement('span', { text: String(position + 1), styles: { color: 'rgba(255,255,255,.45)' } }),
                    div({ styles: { width: '8px', height: '8px', borderRadius: '50%', background: `#${entry.color.toString(16).padStart(6, '0')}` } }),
                    createElement('span', { text: entry.name }),
                    createElement('span', {
                        text: entry.isPlayer ? '—' : `${entry.gap >= 0 ? '+' : '−'}${Math.abs(Math.round(entry.gap))} m`,
                        className: 'hud-num',
                        styles: { fontSize: '13px', color: 'rgba(232,240,236,.56)' },
                    }),
                ],
            })));
        },
    };
}

// Tabla de vueltas para la pantalla de resultados.
export function createLapTable(laps) {
    const rows = laps.filter((lap) => lap.work);
    if (!rows.length) return null;
    return div({
        styles: { display: 'grid', gap: '6px', width: '100%', marginBottom: '16px' },
        children: [
            createElement('div', { text: 'VUELTAS', styles: { fontSize: '11px', letterSpacing: '1.5px', fontWeight: 800, color: 'rgba(255,255,255,.55)' } }),
            ...rows.map((lap) => div({
                styles: {
                    display: 'grid', gridTemplateColumns: '1fr auto auto auto', gap: '12px', alignItems: 'center',
                    padding: '8px 12px', borderRadius: '10px', background: 'rgba(255,255,255,.05)', fontSize: '13px',
                },
                children: [
                    createElement('strong', { text: lap.label }),
                    createElement('span', { text: `${lap.avgPower} W`, styles: { fontFamily: typography.fontMono } }),
                    createElement('span', {
                        text: lap.percent != null ? `${lap.percent}%` : '--',
                        styles: { color: lap.percent != null && Math.abs(lap.percent - 100) <= 5 ? '#63e0b5' : '#ffd379', fontWeight: 700 },
                    }),
                    createElement('span', { text: lap.zonePercent != null ? `${lap.zonePercent}% zona` : '', styles: { color: 'rgba(255,255,255,.55)', fontSize: '12px' } }),
                ],
            })),
        ],
    });
}

/**
 * Minimapa de la ruta: contorno visto desde arriba con un punto por ciclista (tú, rivales y fantasma).
 * El contorno se escala para caber en el lienzo; los puntos se recolocan en cada update(mapState). La ruta puede ser
 * un circuito (`closed`) o abierta, con salida y meta.
 */
export function createMiniMap({ size = 132 } = {}) {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const canvas = createElement('canvas', {
        attrs: { width: String(size * ratio), height: String(size * ratio), 'aria-hidden': 'true' },
        styles: { width: `${size}px`, height: `${size}px`, display: 'block' },
    });
    const element = div({
        className: 'hud-panel hud-map',
        attrs: { title: 'Mapa de la ruta' },
        styles: { position: 'absolute', right: '18px', top: '124px', transition: 'opacity .25s ease', '--hud-delay': '0.3s' },
        children: [canvas],
    });
    const ctx = canvas.getContext('2d');
    let frame = null;
    let enabled = true;
    const hex = (color) => `#${color.toString(16).padStart(6, '0')}`;

    // Escala y centro para que el contorno quepa con margen (se calcula una vez por contorno).
    function fit(outline) {
        const xs = outline.map((p) => p.x);
        const zs = outline.map((p) => p.z);
        const [minX, maxX, minZ, maxZ] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
        const scale = (size * ratio * 0.84) / Math.max(maxX - minX, maxZ - minZ, 1);
        const cx = (minX + maxX) / 2;
        const cz = (minZ + maxZ) / 2;
        // Vista desde arriba con +z hacia arriba de la pantalla.
        return { outline, at: ({ x, z }) => [size * ratio / 2 + (x - cx) * scale, size * ratio / 2 - (z - cz) * scale] };
    }

    function pointAt(t, closed) {
        const { outline } = frame;
        // En un circuito t da la vuelta; en una ruta abierta va de la salida (0) a la meta (1).
        const position = closed ? (((t % 1) + 1) % 1) * outline.length : Math.min(1, Math.max(0, t)) * (outline.length - 1);
        const index = Math.min(Math.floor(position), outline.length - 1);
        const next = outline[closed ? (index + 1) % outline.length : Math.min(index + 1, outline.length - 1)];
        const current = outline[index];
        const u = position - index;
        return frame.at({ x: current.x + (next.x - current.x) * u, z: current.z + (next.z - current.z) * u });
    }

    function dot([x, y], radius, fill, stroke) {
        ctx.beginPath();
        ctx.arc(x, y, radius * ratio, 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.fill();
        if (stroke) {
            ctx.lineWidth = 2 * ratio;
            ctx.strokeStyle = stroke;
            ctx.stroke();
        }
    }

    return {
        element,
        update(mapState) {
            if (!enabled || !mapState?.outline?.length) return;
            if (!frame || frame.outline !== mapState.outline) frame = fit(mapState.outline);
            const closed = mapState.closed !== false;
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.beginPath();
            mapState.outline.forEach((point, index) => {
                const [x, y] = frame.at(point);
                if (index === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            });
            if (closed) ctx.closePath();
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            ctx.lineWidth = 6 * ratio;
            ctx.strokeStyle = 'rgba(255,255,255,.14)';
            ctx.stroke();
            ctx.lineWidth = 2 * ratio;
            ctx.strokeStyle = 'rgba(255,255,255,.5)';
            ctx.stroke();
            // Salida/meta (y en una ruta abierta, la meta en su extremo).
            const [sx, sy] = pointAt(0, closed);
            ctx.fillStyle = '#ffd379';
            ctx.fillRect(sx - 4 * ratio, sy - 1.5 * ratio, 8 * ratio, 3 * ratio);
            if (!closed) {
                const [fx, fy] = pointAt(1, closed);
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(fx - 4 * ratio, fy - 1.5 * ratio, 8 * ratio, 3 * ratio);
            }
            mapState.rivals.forEach(({ t, color }) => dot(pointAt(t, closed), 3.2, hex(color)));
            if (mapState.ghost !== null && mapState.ghost !== undefined) dot(pointAt(mapState.ghost, closed), 3.2, 'rgba(142,217,255,.75)');
            dot(pointAt(mapState.player, closed), 5, colors.primary, '#ffffff');
        },
        /** Visible salvo con el HUD oculto. */
        setMode(mode) {
            enabled = mode !== 'hidden';
            element.style.opacity = enabled ? '1' : '0';
        },
    };
}

/**
 * Perfil de la ruta (como el de Zwift): silueta coloreada por pendiente, tu posición, la pendiente actual (coloreada
 * por dureza), la velocidad y lo que falta hasta la cima. En la expedición la ruta es el entrenamiento completo.
 */
export function createClimbProfile({ width = 220, height = 54 } = {}) {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const canvas = createElement('canvas', {
        attrs: { width: String(width * ratio), height: String(height * ratio), 'aria-hidden': 'true' },
        styles: { width: `${width}px`, height: `${height}px`, display: 'block' },
    });
    const grade = createElement('strong', { text: '0,0', className: 'hud-num hud-num--md' });
    const speed = createElement('span', { text: '0', className: 'hud-num', styles: { fontSize: '18px', color: 'rgba(242,246,243,.82)' } });
    const summit = createElement('span', { text: '', className: 'hud-label', styles: { color: '#ffd379', marginLeft: 'auto' } });
    const element = div({
        className: 'hud-panel hud-profile',
        attrs: { title: 'Perfil de la ruta' },
        styles: {
            position: 'absolute', left: '18px', bottom: '18px', display: 'flex', flexDirection: 'column', gap: '8px',
            transition: 'opacity .25s ease', '--hud-delay': '0.2s',
        },
        children: [
            div({
                styles: { display: 'flex', alignItems: 'baseline', gap: '6px' },
                children: [grade, createElement('span', { text: '%', className: 'hud-unit' }), div({ styles: { width: '10px' } }),
                    speed, createElement('span', { text: 'km/h', className: 'hud-unit' }), summit],
            }),
            canvas,
        ],
    });
    const ctx = canvas.getContext('2d');
    let enabled = true;
    let lastText = '';

    // Color por dureza: verde en llano, amarillo, naranja y rojo en rampas; azul en bajada.
    const gradeColor = (value) => {
        if (value <= -2) return '#5cc8ff';
        if (value < 3) return '#63e0b5';
        if (value < 6) return '#ffd379';
        if (value < 9) return '#ff9a4d';
        return '#ff5a6e';
    };

    return {
        element,
        update(profile) {
            if (!enabled || !profile?.samples) return;
            const { samples, position } = profile;
            const min = Math.min(...samples);
            const max = Math.max(...samples);
            const w = canvas.width;
            const h = canvas.height;
            const pad = 4 * ratio;
            const x = (index) => (index / (samples.length - 1)) * w;
            const y = (value) => h - pad - ((value - min) / Math.max(max - min, 1)) * (h - pad * 2);
            ctx.clearRect(0, 0, w, h);
            // Silueta rellena, con cada tramo coloreado según su pendiente.
            for (let index = 0; index < samples.length - 1; index += 1) {
                const rise = ((samples[index + 1] - samples[index]) / (profile.length / (samples.length - 1))) * 100;
                ctx.beginPath();
                ctx.moveTo(x(index), h);
                ctx.lineTo(x(index), y(samples[index]));
                ctx.lineTo(x(index + 1), y(samples[index + 1]));
                ctx.lineTo(x(index + 1), h);
                ctx.closePath();
                ctx.fillStyle = `${gradeColor(rise)}55`;
                ctx.fill();
            }
            ctx.beginPath();
            samples.forEach((value, index) => (index ? ctx.lineTo(x(index), y(value)) : ctx.moveTo(x(index), y(value))));
            ctx.lineWidth = 2 * ratio;
            ctx.strokeStyle = 'rgba(255,255,255,.7)';
            ctx.stroke();
            // Tu posición en la vuelta.
            const px = position * w;
            const sample = samples[Math.min(samples.length - 1, Math.round(position * (samples.length - 1)))];
            ctx.beginPath();
            ctx.moveTo(px, 0);
            ctx.lineTo(px, h);
            ctx.lineWidth = 1.5 * ratio;
            ctx.strokeStyle = 'rgba(255,255,255,.35)';
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(px, y(sample), 4.5 * ratio, 0, Math.PI * 2);
            ctx.fillStyle = colors.primary;
            ctx.fill();
            ctx.lineWidth = 2 * ratio;
            ctx.strokeStyle = '#fff';
            ctx.stroke();

            const text = `${profile.grade.toFixed(1)}|${Math.round(profile.speed * 3.6)}|${profile.toSummit === null ? '' : Math.round(profile.toSummit / 10)}`;
            if (text === lastText) return;
            lastText = text;
            grade.textContent = profile.grade.toFixed(1).replace('.', ',');
            grade.style.color = gradeColor(profile.grade);
            element.style.setProperty('--grade', gradeColor(profile.grade));
            speed.textContent = String(Math.round(profile.speed * 3.6));
            summit.textContent = profile.toSummit === null ? '' : `Cima ${Math.round(profile.toSummit / 10) * 10} m`;
        },
        /** Visible salvo con el HUD oculto. */
        setMode(mode) {
            enabled = mode !== 'hidden';
            element.style.opacity = enabled ? '1' : '0';
        },
    };
}
