import { colors, spacing, typography } from '../utils/theme.js';
import { button, createElement, div, formatTime } from '../utils/dom.js';
import { SessionController, SESSION_STATE } from '../session/SessionController.js';
import { recordMissionProgress } from '../game/ProgressionService.js';
import { WakeLockManager } from '../session/WakeLockManager.js';
import { installSessionDebugHooks, logActiveSessionError } from '../diagnostics/SessionDebugLogger.js';
import { clearActiveSession, closeOrphanDraft, mapSessions } from '../storage/sessions.js';
import { getCoachingState, getHeartRateZone } from '../game/CoachingEngine.js';
import { AudioCueService } from '../game/AudioCueService.js';
import {
    comparable, compareSeries, pickRival, pulseCounts, rivalPoint, rivalPower, seriesRecord, shortDate, summarizeSeries, summarizeSession,
} from '../game/RivalService.js';
import { VoiceCoach, duelPhrase, duelResultPhrase, nextSeriesPhrase, seriesEndPhrase, seriesMoment } from '../game/VoiceCoach.js';
import { PAD_HELP, createPadControls } from '../game/padControls.js';
import { createWorkoutControls } from './workoutControls.js';
import './expedition-hud.css';
import { createSessionResult } from '../components/SessionResult.js';
import { createFitnessTestResultPanel } from '../components/FitnessTestResultPanel.js';
import { LapTracker, createClimbProfile, createDuelPanel, createMiniMap, createRacePanel, createWorkoutStrip } from './expeditionHud.js';
import { blockTitle, createFocusPanel, createSeriesCard } from './hudFocus.js';
import { createAmbientAudio } from '../ride/AmbientAudio.js';
import { getSoundPrefs, saveSoundPrefs } from '../storage/settings.js';
import { expandBlocks, getTargetAtTime, BLOCK_TYPES } from '../workouts/model.js';
import { loadVisualSettings, saveVisualSettings } from '../expedition/visualSettings.js';
import { LANDSCAPES, landscapeFor, workoutSeries } from '../expedition/landscapes.js';
import { formatDuration } from '../expedition/seriesGate.js';
import { summarizeIntensity } from '../session/intensitySummary.js';
import { createSessionFeedbackPanel } from '../components/SessionFeedbackPanel.js';

export function ExpeditionView({
    state,
    workout,
    recoveredSession = null,
    availableWorkouts = [],
    subscribeToState,
    onProgress,
    onExit,
    onSelectWorkout,
    onCompleted,
}) {
    let isDemo = state.connectionState !== 'connected';
    // Sin misión propia (el plan, la biblioteca), el paisaje sale del propio entrenamiento.
    const landscape = landscapeFor(workout, state.settings?.ftp);
    const mission = workout?.mission || {
        id: workout?.missionId || workout?.id,
        version: workout?.missionVersion || 1,
        world: landscape, title: LANDSCAPES[landscape].title, terrain: LANDSCAPES[landscape].terrain,
        objective: 'Completa el entrenamiento', checkpoints: [], decisions: [],
    };
    const visualSettings = loadVisualSettings();
    // Sin FTP guardado, los paneles calculan con el mismo valor de respaldo que la ruta.
    const planFtp = Number(state.settings?.ftp) > 0 ? Number(state.settings.ftp) : 200;
    // Cambia si se salta o alarga un bloque (onPlanChange del controller).
    let totalDuration = Math.max(1, workout?.stats?.totalDuration || 1);
    const recoveredElapsed = Number(recoveredSession?.elapsedTime || recoveredSession?.duration) || 0;
    const canResume = recoveredSession?.workoutId === workout?.id
        && recoveredElapsed > 1
        && recoveredElapsed < totalDuration - 2;
    const container = div({
        attrs: { 'data-view': 'expedition' },
        styles: {
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            background: '#090b12',
            overflow: 'hidden',
            color: colors.text,
        },
    });

    const canvas = createElement('canvas', {
        attrs: { 'aria-label': 'Valle de Aurora en tres dimensiones' },
        styles: {
            width: '100%',
            height: '100%',
            display: 'block',
            background: 'linear-gradient(#6d97b9, #abc4ad)',
        },
    });
    container.appendChild(canvas);

    const loadingScene = div({
        attrs: { role: 'status', 'aria-live': 'polite' },
        styles: {
            position: 'absolute',
            inset: 0,
            zIndex: 2,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'radial-gradient(circle at 50% 35%, rgba(63,102,98,.45), rgba(5,10,14,.96))',
            transition: 'opacity .5s ease',
            pointerEvents: 'none',
        },
        children: [
            div({
                styles: { textAlign: 'center' },
                children: [
                    createElement('strong', {
                        text: `CREANDO ${String(mission.title).toUpperCase()}`,
                        styles: { display: 'block', color: '#75ebc1', letterSpacing: '2px' },
                    }),
                    createElement('span', {
                        text: 'Preparando carretera, luz y ciclista…',
                        styles: { display: 'block', marginTop: spacing.sm, color: 'rgba(255,255,255,.66)' },
                    }),
                ],
            }),
        ],
    });
    container.appendChild(loadingScene);

    const hud = div({
        styles: {
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            padding: 'max(16px, env(safe-area-inset-top)) 18px max(18px, env(safe-area-inset-bottom))',
        },
    });
    hud.classList.add('hud-layer');
    container.classList.add('exp-hud');
    container.appendChild(hud);

    const modeLabel = createElement('div', {
        text: isDemo ? 'MODO DEMO' : 'D100 · ERG',
        styles: {
            position: 'absolute',
            left: '18px',
            top: '18px',
            padding: '4px 9px',
            borderRadius: '999px',
            background: isDemo ? 'rgba(255,204,0,.12)' : 'rgba(0,212,170,.1)',
            color: isDemo ? colors.warning : colors.success,
            fontSize: '10px',
            fontWeight: 700,
            letterSpacing: '.6px',
            opacity: '.8',
        },
    });
    // Panel principal (potencia u objetivo siguiente, tiempo del bloque y pulso) y resultado de la última serie.
    const focusPanel = createFocusPanel();
    const seriesCard = createSeriesCard();
    hud.append(focusPanel.element, modeLabel, seriesCard.element);

    const stagePrompt = createElement('div', {
        text: 'Alcanza al guía y entra en ritmo',
        styles: {
            position: 'absolute',
            top: '102px',
            left: '50%',
            transform: 'translateX(-50%)',
            padding: '8px 14px',
            borderRadius: '12px',
            color: 'rgba(255,255,255,.86)',
            background: 'rgba(5,12,16,.76)',
            fontSize: '18px',
            fontWeight: 700,
            letterSpacing: '.3px',
            maxWidth: 'min(640px, 82vw)',
            textAlign: 'center',
            opacity: '0',
            transition: 'opacity .28s ease, transform .28s ease',
        },
    });
    hud.appendChild(stagePrompt);

    // Aviso de reconexión BLE: grande para leerlo a 2 m, por encima de la pausa y visible
    // aunque el HUD esté oculto. El botón aparece si la reconexión automática no basta.
    const deviceAlertText = createElement('span', { styles: { fontSize: '22px', fontWeight: 800 } });
    const deviceAlertButton = button({
        styles: {
            display: 'none', padding: '10px 18px', borderRadius: '12px', border: 'none', cursor: 'pointer',
            background: '#ffd379', color: '#14110a', fontSize: '18px', fontWeight: 800,
        },
    });
    const deviceAlert = div({
        attrs: { role: 'status', 'aria-live': 'polite', 'data-device-alert': '' },
        styles: {
            position: 'absolute', top: '160px', left: '50%', transform: 'translateX(-50%)', zIndex: 6,
            display: 'none', alignItems: 'center', gap: '16px', padding: '14px 22px', borderRadius: '16px',
            background: 'rgba(40,26,4,.9)', border: '2px solid #ffd379', color: '#ffe6ad',
            maxWidth: 'calc(100vw - 32px)', flexWrap: 'wrap', justifyContent: 'center', pointerEvents: 'auto',
        },
        children: [deviceAlertText, deviceAlertButton],
    });
    container.appendChild(deviceAlert);

    const bottom = div({
        styles: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px', marginTop: 'auto' },
    });
    hud.appendChild(bottom);

    // Detalle del modo «Completo»: consejo, media del bloque, cadencia y Flow.
    const coach = createElement('strong', {
        text: 'Adapta el ritmo',
        className: 'hud-coach',
        attrs: { role: 'status', 'aria-live': 'polite' },
    });
    const lapAverage = createElement('span');
    const actualCadence = createElement('span');
    const combo = createElement('span', { text: 'FLOW 0%', styles: { color: colors.primary } });
    const coachRow = div({
        className: 'hud-detail',
        children: [coach, div({ className: 'hud-detail__row', children: [lapAverage, actualCadence, combo] })],
    });

    // Perfil del entrenamiento, vueltas/series y clasificación del pelotón.
    let workoutStrip = createWorkoutStrip({ workout, ftp: state.settings.ftp, totalDuration });
    const lapTracker = new LapTracker();
    const racePanel = createRacePanel();
    racePanel.setEnabled(visualSettings.rivals !== false);
    const duelPanel = createDuelPanel();
    const miniMap = createMiniMap();
    const climbProfile = createClimbProfile();
    workoutStrip.element.append(coachRow);
    bottom.append(workoutStrip.element);
    hud.append(duelPanel.element, racePanel.element, miniMap.element, climbProfile.element);
    const applyHudExtras = () => {
        // Esencial: solo el panel principal y el entrenamiento. Clasificación, mapa, puerto y detalle, en «Completo».
        const extras = visualSettings.hud === 'full' ? 'full' : 'hidden';
        racePanel.setMode(extras);
        miniMap.setMode(extras);
        climbProfile.setMode(extras);
        coachRow.style.display = extras === 'full' ? '' : 'none';
        const opacity = visualSettings.hud === 'hidden' ? '0' : '1';
        for (const element of [focusPanel.element, seriesCard.element, duelPanel.element, modeLabel, workoutStrip.element]) {
            element.style.opacity = opacity;
            element.setAttribute('aria-hidden', String(opacity === '0'));
        }
        if (visualSettings.hud === 'hidden') stagePrompt.style.opacity = '0';
    };
    applyHudExtras();

    const controls = div({
        styles: {
            position: 'absolute',
            right: '18px',
            bottom: '18px',
            display: 'flex',
            justifyContent: 'flex-end',
            flexWrap: 'wrap',
            gap: spacing.sm,
            maxWidth: 'calc(100vw / var(--hud-chrome-scale, 1) - 36px)',
            pointerEvents: 'auto',
            zIndex: 5,
        },
    });
    controls.classList.add('hud-chrome');
    const pauseButton = button({
        text: 'Pausar',
        attrs: { 'aria-label': 'Pausar expedición', disabled: 'true' },
        styles: compactButtonStyles(),
    });
    const finishButton = button({
        text: 'Finalizar',
        attrs: { 'aria-label': 'Finalizar expedición', disabled: 'true' },
        styles: { ...compactButtonStyles(), color: colors.error },
    });
    const cameraButton = button({
        text: `CAM · ${cameraLabel(visualSettings.camera)}`,
        attrs: { 'aria-label': 'Cambiar cámara' },
        className: 'hud-btn',
    });
    const hudButton = button({
        text: `HUD · ${hudLabel(visualSettings.hud)}`,
        attrs: { 'aria-label': 'Cambiar información visible' },
        className: 'hud-btn',
    });
    // Tamaño del HUD: en un monitor grande a un par de metros, «Grande» o «Lejos» amplían todos los paneles.
    const sizeButton = button({
        text: `TAMAÑO · ${hudSizeLabel(visualSettings.hudSize)}`,
        attrs: { 'aria-label': 'Cambiar el tamaño del HUD' },
        className: 'hud-btn',
    });
    // Sonido ambiente (viento, rodadura, rueda libre, público); la preferencia se comparte con el modo ruta.
    const ambient = createAmbientAudio();
    const soundPrefs = getSoundPrefs();
    ambient.setVolume(soundPrefs.volume);
    ambient.setEnabled(soundPrefs.enabled);
    ambient.setPlace(mission.world);
    const soundButton = button({
        text: `SONIDO · ${soundPrefs.enabled ? 'Sí' : 'No'}`,
        attrs: { 'aria-label': 'Activar o silenciar el sonido ambiente' },
        className: 'hud-btn',
    });
    const voice = new VoiceCoach({
        enabled: soundPrefs.voice ?? state.settings.soundEnabled !== false,
        volume: (state.settings.soundVolume ?? 0.55) / 0.55,
        onSpeaking: (speaking) => ambient.duck(speaking),
    });
    const voiceButton = button({
        text: `VOZ · ${voice.enabled ? 'Sí' : 'No'}`,
        attrs: { 'aria-label': 'Activar o silenciar la voz' },
        className: 'hud-btn',
    });
    const visualControls = div({
        className: 'hud-panel hud-toolbar hud-chrome',
        styles: {
            position: 'absolute',
            top: '72px',
            right: '18px',
            display: 'flex',
            gap: '2px',
            flexWrap: 'wrap',
            justifyContent: 'flex-end',
            pointerEvents: 'auto',
        },
        children: [cameraButton, hudButton, sizeButton, soundButton, voiceButton],
    });
    // Controles del entrenamiento (intensidad, saltar/alargar bloque, ERG), encima de pausa y finalizar.
    const nudgeIntensity = (delta) => {
        if (controller?.state !== SESSION_STATE.RUNNING && controller?.state !== SESSION_STATE.PAUSED) return null;
        return changeIntensity(controller.getAssistState().intensity + delta);
    };
    const skipBlock = () => {
        // Se marca antes: al saltar, el cambio de bloque llega dentro de la misma llamada.
        cutShort = true;
        if (controller?.skipBlock()) showStagePrompt('Bloque saltado');
        else cutShort = false;
    };
    const extendBlock = (seconds) => {
        if (controller?.extendBlock(seconds)) showStagePrompt(`Bloque alargado ${Math.round(seconds / 60)} min`);
    };
    const changeIntensity = (percent) => {
        const applied = controller?.setIntensity(percent) ?? percent;
        workoutControls.setIntensity(applied);
        syncFocusBlock();
        rematchRivals();
        // La ruta se replanifica con la nueva intensidad (la velocidad prevista cambia).
        if (routeSynced) {
            renderer?.syncWorkout?.({ powerScale: applied / 100, elapsed: latestTick?.totalElapsedTime || 0, force: true });
        }
        showStagePrompt(`Intensidad ${applied} %`);
        return applied;
    };
    const toggleErg = (enabled) => {
        const applied = controller?.setErgEnabled(enabled) ?? enabled;
        workoutControls.setErgEnabled(applied);
        showStagePrompt(applied ? 'ERG activado · el rodillo marca la potencia' : 'ERG desactivado · cambia libremente');
    };
    const workoutControls = createWorkoutControls({
        onIntensityChange: changeIntensity,
        onSkip: skipBlock,
        onExtend: extendBlock,
        onErgToggle: toggleErg,
    });
    workoutControls.setDisabled(true);
    Object.assign(controls.style, { flexDirection: 'column', alignItems: 'flex-end' });
    controls.append(workoutControls.element, div({
        styles: { display: 'flex', gap: spacing.sm, justifyContent: 'flex-end' },
        children: [pauseButton, finishButton],
    }));

    const pauseTitle = createElement('strong', {
        text: 'PAUSA',
        styles: { fontFamily: typography.fontDisplay, fontSize: 'clamp(40px, 10vw, 64px)', letterSpacing: '4px', lineHeight: 1 },
    });
    const pauseReason = createElement('p', {
        text: 'Tu sesión está detenida. El tiempo no corre.',
        styles: { margin: '10px 0 22px', color: 'rgba(255,255,255,.7)', fontSize: typography.sizes.sm },
    });
    const resumeBig = button({
        text: 'Reanudar',
        styles: { ...compactButtonStyles(), minHeight: '56px', padding: '0 34px', fontSize: '16px', color: colors.success, borderColor: 'rgba(99,224,181,.5)' },
    });
    const pauseOverlay = div({
        attrs: { role: 'dialog', 'aria-label': 'Sesión en pausa' },
        styles: {
            position: 'absolute', inset: 0, zIndex: 4, display: 'none', flexDirection: 'column',
            alignItems: 'center', justifyContent: 'center', textAlign: 'center',
            background: 'rgba(5,9,14,.62)', backdropFilter: 'blur(6px)', pointerEvents: 'auto',
        },
        children: [pauseTitle, pauseReason, resumeBig],
    });
    container.appendChild(pauseOverlay);
    container.appendChild(visualControls);
    container.appendChild(controls);

    // Como en Zwift/MyWhoosh, los controles solo aparecen un momento al mover el ratón, tocar o pulsar una tecla.
    const CHROME_VISIBLE_MS = 3000;
    const chrome = [visualControls, controls];
    let chromeTimer = null;
    let chromeHover = false;
    let chromeHintShown = false;
    const setChromeVisible = (visible) => chrome.forEach((element) => {
        element.style.opacity = visible ? '1' : '0';
        element.style.pointerEvents = visible ? 'auto' : 'none';
    });
    function showChrome() {
        clearTimeout(chromeTimer);
        setChromeVisible(true);
    }
    function revealChrome() {
        showChrome();
        if (controller?.state !== SESSION_STATE.RUNNING) return;
        chromeTimer = setTimeout(() => {
            if (!chromeHover) setChromeVisible(false);
        }, CHROME_VISIBLE_MS);
    }
    chrome.forEach((element) => {
        element.style.transition = 'opacity .3s ease';
        element.addEventListener('pointerenter', () => { chromeHover = true; showChrome(); });
        element.addEventListener('pointerleave', () => { chromeHover = false; revealChrome(); });
    });
    container.addEventListener('pointermove', revealChrome);
    container.addEventListener('pointerdown', revealChrome);

    const decisionOverlay = div({
        attrs: { role: 'dialog', 'aria-label': 'Elige una ruta' },
        styles: {
            position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%, -50%)',
            width: 'min(760px, calc(100vw - 28px))', display: 'none', zIndex: 5,
            padding: '20px', borderRadius: '24px', background: 'rgba(5,12,16,.94)',
            border: '1px solid rgba(255,255,255,.18)', boxShadow: '0 28px 90px rgba(0,0,0,.55)',
            pointerEvents: 'auto', backdropFilter: 'blur(16px)', textAlign: 'center',
        },
    });
    const decisionTitle = createElement('h2', { text: 'Elige tu ruta', styles: { margin: '0 0 6px' } });
    const decisionCountdown = createElement('p', { text: 'Ruta segura en 8 s', styles: { color: colors.textMuted, margin: '0 0 16px' } });
    const decisionButtons = div({ styles: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px' } });
    decisionOverlay.append(decisionTitle, decisionCountdown, decisionButtons);
    container.appendChild(decisionOverlay);

    const briefing = div({
        styles: {
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: spacing.lg,
            background: 'rgba(5,7,12,.58)',
            backdropFilter: 'blur(9px)',
        },
    });
    const card = div({
        styles: {
            width: 'min(680px, 94vw)',
            maxHeight: '90vh',
            overflowY: 'auto',
            padding: 'clamp(22px, 4vw, 36px)',
            borderRadius: '30px',
            background: 'linear-gradient(145deg, rgba(18,34,39,.96), rgba(7,13,18,.98))',
            border: '1px solid rgba(255,255,255,.13)',
            boxShadow: '0 30px 100px rgba(0,0,0,.62)',
        },
    });
    card.append(
        createElement('div', {
            text: `${mission.title.toUpperCase()} · V${mission.version}`,
            styles: { color: '#75ebc1', fontSize: typography.sizes.xs, fontWeight: 800, letterSpacing: '1.8px' },
        }),
        createElement('h1', {
            text: workout?.name || 'Entrenamiento libre',
            styles: {
                margin: '10px 0 6px',
                fontFamily: typography.fontDisplay,
                fontSize: 'clamp(30px, 6vw, 46px)',
                lineHeight: 1,
            },
        }),
        createElement('p', {
            text: isDemo
                ? 'Cruza el valle, alcanza al guía y conquista la cima con potencia simulada.'
                : 'Tu esfuerzo mueve al ciclista. Mantén el objetivo para alcanzar al guía, superar el puerto y abrir el paso hacia la cima.',
            styles: { color: 'rgba(255,255,255,.64)', lineHeight: 1.6, marginBottom: spacing.md },
        }),
    );

    const missionStats = div({
        styles: {
            display: 'grid',
            gridTemplateColumns: 'repeat(3, 1fr)',
            gap: spacing.sm,
            margin: `${spacing.md} 0 ${spacing.lg}`,
        },
        children: [
            briefingStat('DURACIÓN', formatTime(workout?.stats?.totalDuration || 0)),
            briefingStat('TERRENO', mission.terrain || 'Ruta mixta'),
            briefingStat('MISIÓN', mission.objective || 'Completar'),
        ],
    });
    card.appendChild(missionStats);

    const visualConfig = div({
        styles: {
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
            gap: spacing.sm,
            marginBottom: spacing.lg,
        },
    });
    const expeditionWorkouts = availableWorkouts.filter((candidate) => candidate?.mission && candidate.id);
    if (workout?.id && !expeditionWorkouts.some((candidate) => candidate.id === workout.id)) {
        expeditionWorkouts.unshift(workout);
    }
    if (expeditionWorkouts.length > 1) {
        const workoutSelect = configSelect(
            'Entrenamiento · duración',
            expeditionWorkouts.map((candidate) => [
                candidate.id,
                `${candidate.name} · ${formatTime(candidate.stats?.totalDuration || 0)}`,
            ]),
            workout.id,
        );
        workoutSelect.select.addEventListener('change', () => {
            const nextWorkout = expeditionWorkouts.find((candidate) => candidate.id === workoutSelect.select.value);
            if (nextWorkout && nextWorkout.id !== workout.id) onSelectWorkout?.(nextWorkout);
        });
        visualConfig.appendChild(workoutSelect.wrapper);
    }
    const cameraSelect = configSelect('Cámara', [
        ['close', 'Cercana'],
        ['standard', 'Dinámica'],
        ['wide', 'Panorámica'],
    ], visualSettings.camera);
    const hudSelect = configSelect('Datos en pantalla', [
        ['essential', 'Esenciales'],
        ['full', 'Completos'],
        ['hidden', 'Inmersivo'],
    ], visualSettings.hud);
    const hudSizeSelect = configSelect('Tamaño de los datos', [
        ['normal', 'Normal'],
        ['large', 'Grande'],
        ['far', 'Pantalla lejana'],
    ], visualSettings.hudSize, 'Para un monitor grande a un par de metros de la bici.');
    const qualitySelect = configSelect('Calidad', [
        ['auto', 'Automática'],
        ['low', 'Baja'],
        ['medium', 'Equilibrada'],
        ['high', 'Alta'],
    ], visualSettings.quality);
    const rivalsSelect = configSelect('Pelotón', [
        ['on', 'Con rivales'],
        ['off', 'En solitario'],
    ], visualSettings.rivals === false ? 'off' : 'on', 'Ciclistas que rueden contigo y clasificación en vivo.');
    visualConfig.append(cameraSelect.wrapper, hudSelect.wrapper, hudSizeSelect.wrapper, qualitySelect.wrapper, rivalsSelect.wrapper);
    const configDetails = createElement('details', {
        styles: { marginBottom: spacing.lg },
        children: [
            createElement('summary', {
                text: 'Ajustes de la sesión · cámara, datos, calidad y pelotón',
                styles: { cursor: 'pointer', color: 'rgba(255,255,255,.62)', fontSize: typography.sizes.sm, fontWeight: 700, marginBottom: spacing.sm },
            }),
            visualConfig,
        ],
    });
    visualConfig.style.marginBottom = '0';
    card.appendChild(configDetails);
    const startButton = button({
        text: canResume
            ? 'Empezar desde cero'
            : (isDemo ? 'Probar expedición' : 'Comenzar expedición'),
        styles: {
            width: '100%',
            minHeight: '52px',
            border: 0,
            borderRadius: '15px',
            background: `linear-gradient(135deg, ${colors.primary}, ${colors.primaryLight})`,
            color: '#101010',
            fontWeight: 800,
            cursor: 'pointer',
        },
    });
    const resumeButton = canResume ? button({
        text: `Continuar · quedan ${formatTime(totalDuration - recoveredElapsed)}`,
        styles: {
            ...compactButtonStyles(),
            width: '100%',
            minHeight: '52px',
            marginBottom: spacing.sm,
            color: colors.success,
            borderColor: 'rgba(99,224,181,.38)',
        },
    }) : null;
    const backButton = button({
        text: 'Volver a rutas',
        styles: { ...compactButtonStyles(), width: '100%', marginTop: spacing.sm },
        events: { click: onExit },
    });
    if (resumeButton) card.appendChild(resumeButton);
    card.appendChild(startButton);
    let firstIntervalStart = 0;
    const firstInterval = expandBlocks(workout?.blocks || []).find((block) => {
        if (block.type === BLOCK_TYPES.INTERVAL) return true;
        firstIntervalStart += block.duration;
        return false;
    });
    const seriesStartButton = firstInterval && firstIntervalStart >= 30 ? button({
        text: 'Empezar 30 s antes de la primera serie',
        styles: { ...compactButtonStyles(), width: '100%', marginTop: spacing.sm },
        events: { click: () => startMission({ startAtSeconds: firstIntervalStart - 30 }).catch(handleStartError) },
    }) : null;
    if (seriesStartButton) card.appendChild(seriesStartButton);
    card.appendChild(backButton);
    briefing.appendChild(card);
    container.appendChild(briefing);

    let renderer;
    let controller;
    const removeSessionDebugHooks = installSessionDebugHooks();
    let unsubscribe;
    let connectionLost = false;
    let connectionPausePromise = null;
    // La pausa la provocó el corte del rodillo (no el usuario): al reconectar se reanuda sola.
    let pausedByConnection = false;
    let hrWasConnected = false;
    let hrReconnecting = false;
    let deviceAlertTarget = null;
    let demoInterval;
    let currentTarget = null;
    let lastBlock = null;
    let lastFlow = 0;
    let hiddenAt = null;
    let promptTimeout = null;
    let finishConfirmTimeout = null;
    let decisionTimeout = null;
    let decisionInterval = null;
    let activeDecision = null;
    // Tu rival eres tú: resumen de tus sesiones anteriores, la elegida para hoy y el duelo de la serie en curso.
    const historyReady = mapSessions(summarizeSession).catch(() => []);
    let history = [];
    const rivals = new Map(); // índice de bloque -> { date, past }: la serie de otro día contra la que se corre
    let duel = null; // { past, date, index, limit, gap, elapsed }
    let cutShort = false; // la serie en curso se ha saltado o la sesión se ha terminado a mano
    let lastHeartRate = null;
    let lastPower = 0;
    let celebrateUntil = 0;
    const duels = []; // metros de diferencia al acabar cada duelo
    const ownSeries = []; // series ya hechas hoy: también cuentan como marca a batir
    const lapOutcomes = new Map(); // índice de bloque -> { text, record }
    let latestTick = null;
    // La ruta sigue al entrenamiento en directo (bloques saltados o alargados, intensidad) una vez colocada al empezar.
    let routeSynced = false;
    let lastCountdownSecond = null;
    let earlyResult = null; // { gap, at }: duelo resuelto con la serie aún en marcha, pendiente de decir
    const spoken = new Set(); // avisos de voz ya dichos en el bloque en curso
    let seriesCardTimeout = null;
    let previousCoachStatus = 'adapting';
    const reachedCheckpoints = new Set();
    const shownDecisions = new Set();
    const blockTypeCounts = new Map();
    const audio = new AudioCueService({
        enabled: state.settings.soundEnabled,
        vibrationEnabled: state.settings.vibrationEnabled,
        volume: state.settings.soundVolume ?? 0.55,
    });
    const wakeLock = new WakeLockManager();

    let viewClosed = false;
    const rendererReady = initializeRenderer();
    const applyResponsiveLayout = () => {
        // La escala va primero: todas las medidas de abajo se leen ya con el HUD a su tamaño final.
        // Los botones (que solo salen al mover el ratón) crecen la mitad que las cifras para no chocar entre sí.
        const scale = hudScale(visualSettings.hudSize);
        const chromeScale = Math.round((1 + (scale - 1) / 2) * 100) / 100;
        container.style.setProperty('--hud-scale', String(scale));
        container.style.setProperty('--hud-chrome-scale', String(chromeScale));
        const compact = window.innerWidth < 600;
        // Las medidas de pantalla se pasan a px del HUD (sin zoom) dividiendo por la escala.
        const focusRect = focusPanel.element.getBoundingClientRect();
        const margin = compact ? 12 : 18;
        let below = Math.round((focusPanel.element.offsetTop + focusPanel.element.offsetHeight)) + 10;
        // Si no queda hueco al lado del panel (móvil, ventana estrecha), bajan la etiqueta del modo y la clasificación.
        const tight = focusRect.left / scale < 110;
        modeLabel.style.top = tight ? `${below}px` : '18px';
        const leftTop = tight ? below + 32 : below;
        duelPanel.element.style.left = racePanel.element.style.left = `${margin}px`;
        duelPanel.element.style.top = `${leftTop}px`;
        racePanel.element.style.top = `${duelPanel.visible ? leftTop + duelPanel.element.offsetHeight + 10 : leftTop}px`;
        // El resultado de la serie va al lado del panel principal; si no cabe, debajo.
        const card = seriesCard.element;
        card.style.top = `${focusPanel.element.offsetTop}px`;
        card.style.right = `${margin}px`;
        if (seriesCard.visible && card.getBoundingClientRect().left < focusRect.right + 10) {
            card.style.top = `${below}px`;
            // El aviso va centrado: si con su ancho máximo llegaría a la tarjeta, baja por debajo de ella.
            const promptRight = (focusRect.left + focusRect.right) / 2 + (Math.min(640 * scale, window.innerWidth * 0.82) / 2);
            if (promptRight > card.getBoundingClientRect().left) below += card.offsetHeight + 10;
        }
        stagePrompt.style.top = `${below}px`;
        deviceAlert.style.top = `${Math.round(below * scale)}px`;
        // Botones y minimapa cuelgan por debajo de las cifras: nunca las tapan.
        const promptHeight = compact ? Math.max(74, stagePrompt.offsetHeight + 10) : 48;
        // En móvil ocupan todo el ancho: van por debajo del panel del rival.
        const duelBottom = compact && duelPanel.visible ? leftTop + duelPanel.element.offsetHeight + 10 : 0;
        visualControls.style.top = `${Math.round((Math.max(below + promptHeight, duelBottom) * scale) / chromeScale)}px`;
        visualControls.style.right = `${margin}px`;
        const cardBottom = seriesCard.visible ? card.offsetTop + card.offsetHeight : 0;
        miniMap.element.style.top = `${Math.max(cardBottom, Math.round(visualControls.getBoundingClientRect().bottom / scale)) + 10}px`;
        miniMap.element.style.right = `${margin}px`;
        // Los controles (pausa y entrenamiento) suben por encima del panel inferior si se pisan con él.
        controls.style.right = `${margin}px`;
        controls.style.bottom = '18px';
        const controlsRect = controls.getBoundingClientRect();
        const stripRect = workoutStrip.element.getBoundingClientRect();
        const overlaps = stripRect.width > 0 && controlsRect.left < stripRect.right && controlsRect.top < stripRect.bottom;
        const aboveBottom = Math.round((window.innerHeight - bottom.getBoundingClientRect().top) / chromeScale) + 8;
        controls.style.bottom = compact || overlaps ? `${aboveBottom}px` : '18px';
        // En móvil el perfil comparte esquina con los botones de pausa: se oculta. Si pisa el panel del entrenamiento,
        // sube por encima de él.
        climbProfile.element.style.display = compact ? 'none' : 'flex';
        climbProfile.element.style.bottom = '18px';
        const profileRect = climbProfile.element.getBoundingClientRect();
        const profileOverlaps = !compact && profileRect.right > stripRect.left && profileRect.top < stripRect.bottom;
        climbProfile.element.style.bottom = profileOverlaps ? `${bottom.offsetHeight + 26}px` : '18px';
        decisionButtons.style.gridTemplateColumns = compact ? '1fr' : 'repeat(3, 1fr)';
    };
    applyResponsiveLayout();
    window.addEventListener('resize', applyResponsiveLayout);

    // Minimapa (~10 veces por segundo) y sonido ambiente (cada frame) siguen al renderer, no al tick del entrenamiento.
    let lastCadence = 0;
    let ambienceFrame = 0;
    let lastMapDraw = 0;
    const startAmbient = () => ambient.start();
    // El navegador solo deja sonar audio tras un gesto: se intenta al entrar (venimos de un clic) y en el primer toque.
    startAmbient();
    container.addEventListener('pointerdown', startAmbient);
    const ambienceLoop = (now) => {
        const mapState = renderer?.getMapState?.();
        if (mapState && now - lastMapDraw > 100) {
            lastMapDraw = now;
            miniMap.update(mapState);
            climbProfile.update(renderer?.getProfileState?.());
        }
        const running = controller?.state !== SESSION_STATE.PAUSED;
        // Público en la salida y la meta, en los últimos metros de cada subida y en el último minuto de la sesión.
        const length = mapState?.length || 0;
        const toLine = mapState && length ? Math.min(mapState.player, 1 - mapState.player) * length : Infinity;
        const toSummit = renderer?.getProfileState?.()?.toSummit ?? Infinity;
        const remaining = latestTick ? totalDuration - latestTick.totalElapsedTime : totalDuration;
        const crowd = Math.max(
            toLine < 120 ? 1 - toLine / 120 : 0,
            toSummit < 150 ? 0.8 * (1 - toSummit / 150) : 0,
            remaining < 60 ? 0.6 : 0,
            now < celebrateUntil ? 1 : 0,
        );
        ambient.update({
            speed: running ? renderer?.getPlayerSpeed?.() || 0 : 0,
            cadence: running ? lastCadence : 0,
            crowd: running ? crowd : 0,
        });
        ambienceFrame = requestAnimationFrame(ambienceLoop);
    };
    ambienceFrame = requestAnimationFrame(ambienceLoop);
    // El alto de los paneles cambia con el contenido: avisos y botones se recolocan para no pisarlos.
    const bottomObserver = typeof window.ResizeObserver === 'function' ? new window.ResizeObserver(applyResponsiveLayout) : null;
    bottomObserver?.observe(bottom);
    bottomObserver?.observe(focusPanel.element);

    async function initializeRenderer() {
        try {
            const [{ createExpeditionRenderer3D }, { preloadRiderAvatar }, { preloadBikeModel }] = await Promise.all([
                import('../expedition/ExpeditionRenderer3D.js'),
                import('../expedition/AvatarRider.js'),
                import('../expedition/BikeModel.js'),
            ]);
            // El ciclista se monta al crear la escena y no se cambia después: se le da un margen para llegar.
            await Promise.race([
                Promise.all([preloadRiderAvatar(), preloadBikeModel()]),
                new Promise((resolve) => setTimeout(resolve, 3000)),
            ]);
            if (viewClosed) return null; // Se ha salido mientras cargaba: nadie destruiría la escena.
            renderer = createExpeditionRenderer3D(canvas, {
                cameraMode: visualSettings.camera,
                quality: visualSettings.quality,
                reducedMotion: visualSettings.reducedMotion,
                mission,
                riderWeight: Number(state.settings.weight) || 70,
                // El terreno se planifica desde el entrenamiento: subidas en las series, bajadas en las recuperaciones.
                workout,
                ftp: state.settings.ftp,
                onQualityAdapt: () => showStagePrompt('Calidad gráfica ajustada para mantener la fluidez'),
            });
        } catch (error) {
            console.error('No se pudo iniciar Valle de Aurora en 3D:', error);
            const { createExpeditionRenderer } = await import('../expedition/ExpeditionRenderer.js');
            renderer = createExpeditionRenderer(canvas);
            loadingScene.querySelector('span').textContent = 'Modo visual compatible activado';
        } finally {
            requestAnimationFrame(() => {
                loadingScene.style.opacity = '0';
                setTimeout(() => loadingScene.remove(), 550);
            });
        }
        return renderer;
    }

    async function startMission({ resume = false, startAtSeconds = 0 } = {}) {
        isDemo = state.connectionState !== 'connected';
        visualSettings.camera = cameraSelect.select.value;
        visualSettings.hud = hudSelect.select.value;
        visualSettings.hudSize = hudSizeSelect.select.value;
        visualSettings.quality = qualitySelect.select.value;
        visualSettings.rivals = rivalsSelect.select.value !== 'off';
        saveVisualSettings(visualSettings);
        sizeButton.textContent = `TAMAÑO · ${hudSizeLabel(visualSettings.hudSize)}`;
        applyHudExtras();
        applyResponsiveLayout();
        await rendererReady;
        if (viewClosed) return;
        renderer?.setCameraMode?.(visualSettings.camera);
        renderer?.setQuality?.(visualSettings.quality);
        briefing.style.display = 'none';
        audio.unlock();
        renderer?.update({ raceEnabled: visualSettings.rivals !== false });
        racePanel.setEnabled(visualSettings.rivals !== false);
        pauseButton.disabled = false;
        finishButton.disabled = false;
        if (!resume) {
            // Empezar otra no puede borrar lo pedaleado en una sesión que quedó sin terminar.
            await closeOrphanDraft().catch(() => null);
            await clearActiveSession().catch(() => null);
            state.recoveredSession = null;
        }
        // Si se ha salido durante la espera, una sesión nueva se quedaría mandando al rodillo sin pantalla que la pare.
        if (viewClosed) return;
        controller = new SessionController({
            bluetoothManager: isDemo ? null : state.bluetoothManager,
            capabilities: state.deviceCapabilities,
            ftp: state.settings.ftp,
            ergMode: state.settings.trainer?.ergMode,
            deviceName: state.deviceName,
            onStateChange: (sessionState, session) => {
                controller?.debug?.log('view.state.change', {
                    state: sessionState,
                    elapsedSeconds: session?.elapsedTime,
                    connectionState: state.connectionState,
                    documentVisibility: document.visibilityState,
                });
                renderer?.update({ paused: sessionState !== SESSION_STATE.RUNNING });
                if (sessionState === SESSION_STATE.PAUSED) voice.stop();
                // Pedaleando, los controles se esconden; en pausa o fuera de la sesión quedan a la vista.
                if (sessionState === SESSION_STATE.RUNNING) {
                    revealChrome();
                    if (!chromeHintShown) {
                        chromeHintShown = true;
                        showStagePrompt(pads?.isConnected() ? PAD_HELP : 'Mueve el ratón o toca la pantalla para ver los controles');
                    }
                } else {
                    showChrome();
                }
                workoutControls.setDisabled(sessionState !== SESSION_STATE.RUNNING && sessionState !== SESSION_STATE.PAUSED);
                if (sessionState === SESSION_STATE.COMPLETED) {
                    showResult(session).catch((error) => {
                        logActiveSessionError('view.show_result.error', error);
                        console.error('No se pudo guardar el progreso:', error);
                    });
                }
            },
            onTargetChange: (target, result) => {
                currentTarget = target;
                focusPanel.update({ target: Number(target.power) || 0 });
                modeLabel.textContent = isDemo ? 'MODO DEMO' : result.mode.toUpperCase();
                if (result.error) showStagePrompt(result.error);
            },
            onPlanChange: ({ totalDuration: nextTotal, blocks }) => {
                // Bloque saltado o alargado: nuevo total, y la barra del entrenamiento se redibuja con la duración real.
                totalDuration = Math.max(1, nextTotal);
                spoken.clear(); // al alargar el bloque, sus avisos vuelven a tocar
                syncFocusBlock();
                const nextStrip = createWorkoutStrip({ workout, ftp: state.settings.ftp, totalDuration, blocks });
                nextStrip.element.append(coachRow);
                workoutStrip.element.replaceWith(nextStrip.element);
                workoutStrip = nextStrip;
                if (lastBlock) workoutStrip.setBlock(lastBlock, lastBlock.index ?? 0);
                if (latestTick) workoutStrip.setProgress(latestTick.totalElapsedTime);
                applyHudExtras();
                // La subida (o bajada) en curso se alarga en la ruta a partir de donde estás.
                if (routeSynced) renderer?.syncWorkout?.({ blocks, elapsed: latestTick?.totalElapsedTime || 0, force: true });
            },
            onBlockChange: (block) => {
                lastBlock = block;
                controller?.debug?.log('view.block.change', { block });
                showStagePrompt(block.instructions || getStagePrompt(block.type));
                renderer?.update({ blockType: block.type });
                if (routeSynced) {
                    // Al empezar cada bloque se corrige el desfase con el plan (también si se ha saltado el anterior).
                    const blocks = controller?.getBlocks?.() || [];
                    const blockStart = blocks.slice(0, block.index ?? 0).reduce((sum, item) => sum + item.duration, 0);
                    renderer?.syncWorkout?.({ blocks, elapsed: blockStart });
                }
                const finished = closeSeries();
                spoken.clear();
                announceBlock(block, finished);
                earlyResult = null;
                lapTracker.start(block, block.index ?? 0);
                clearTimeout(seriesCardTimeout);
                if (finished) {
                    const { lap, outcome } = finished;
                    if (outcome?.record) audio.cue('record');
                    seriesCard.show(blockTitle(lap, lap.index, planSeries()), lap, outcome);
                    // En el descanso se queda hasta la serie siguiente; si se enlaza con otro esfuerzo, solo un momento.
                    if (block.type !== BLOCK_TYPES.REST) seriesCardTimeout = setTimeout(hideSeriesCard, 8000);
                } else {
                    seriesCard.hide();
                }
                startDuel(block);
                applyResponsiveLayout();
                syncFocusBlock();
                workoutStrip.setBlock(block, block.index ?? 0);
                lastCountdownSecond = null;
                audio.cue('block');
                const count = (blockTypeCounts.get(block.type) || 0) + 1;
                blockTypeCounts.set(block.type, count);
                const decision = (mission.decisions || []).find((candidate) => (
                    candidate.blockType === block.type
                    && (candidate.occurrence || 1) === count
                    && !shownDecisions.has(candidate.id)
                ));
                if (decision) showRouteDecision(decision);
            },
            onTick: (tick) => {
                latestTick = tick;
                workoutControls.setSpiral(Boolean(tick.spiral));
                focusPanel.update({
                    remaining: tick.blockRemainingTime,
                    elapsed: tick.blockElapsedTime,
                    sessionRemaining: totalDuration - tick.totalElapsedTime,
                });
                const progress = Math.max(0, Math.min(1, tick.totalElapsedTime / totalDuration));
                renderer?.update({ progress, elapsed: tick.totalElapsedTime });
                workoutStrip.setProgress(tick.totalElapsedTime);
                racePanel.update(renderer?.getRaceStatus?.());
                const countdown = Math.ceil(tick.blockRemainingTime);
                if (countdown >= 1 && countdown <= 3 && countdown !== lastCountdownSecond) {
                    lastCountdownSecond = countdown;
                    audio.cue('countdown');
                    if (touchesSeries()) voice.say(['uno', 'dos', 'tres'][countdown - 1], { rate: 1.2 });
                }
                for (const checkpoint of mission.checkpoints || []) {
                    if (progress < checkpoint.progress || reachedCheckpoints.has(checkpoint.id)) continue;
                    reachedCheckpoints.add(checkpoint.id);
                    const reached = controller?.addCheckpoint({ id: checkpoint.id, elapsedSeconds: tick.totalElapsedTime });
                    showStagePrompt(reached?.boost ? 'CHECKPOINT · IMPULSO FLOW' : 'CHECKPOINT ALCANZADO');
                    audio.cue('checkpoint');
                }
                updateDuel(tick.blockElapsedTime);
                speakMoments(tick);
            },
        });
        await controller.start({
            workout,
            mission,
            experienceMode: 'expedition',
            recoveredSession: resume ? recoveredSession : null,
            startAtSeconds,
        });
        if (viewClosed) return;
        // Ruta del entrenamiento completo, con el ciclista donde toca si se reanuda o se empieza más tarde.
        renderer?.setWorkout?.({
            blocks: controller.getBlocks(),
            ftp: state.settings.ftp,
            powerScale: (controller.getAssistState?.().intensity || 100) / 100,
            elapsed: resume ? recoveredElapsed : startAtSeconds,
        });
        routeSynced = true;
        historyReady.then((sessions) => {
            if (viewClosed) return;
            history = sessions.filter((session) => session.id !== controller.session?.id);
            // El modo visual compatible (sin 3D) no mide distancias: ahí no hay duelo.
            matchRivals();
            // Si el entrenamiento empieza por una serie, el duelo arranca en cuanto hay rival.
            if (lastBlock && !duel) startDuel(lastBlock);
            applyResponsiveLayout();
        });
        await wakeLock.acquire();
        if (viewClosed) {
            wakeLock.release();
            return;
        }

        if (isDemo) {
            demoInterval = setInterval(() => {
                const ergOn = controller?.getAssistState?.().ergEnabled !== false;
                // Con ERG apagado el demo simula pedalear libre: algo más fuerte y menos constante.
                const target = (currentTarget?.power || state.settings.ftp * 0.65) * (ergOn ? 1 : 1.12);
                const wave = Math.sin(Date.now() / 2600) * target * (ergOn ? 0.07 : 0.16);
                ingest({ power: Math.round(target + wave), cadence: 88, speed: 28, heartRate: 135 });
            }, 250);
        } else {
            unsubscribe = subscribeToState?.((nextState) => {
                syncDeviceAlert(nextState);
                if (nextState.connectionState !== 'connected') {
                    if (!connectionLost) {
                        connectionLost = true;
                        controller?.debug?.log('connection.lost', {
                            connectionState: nextState.connectionState,
                            elapsedSeconds: latestTick?.totalElapsedTime || 0,
                        });
                        showStagePrompt('Rodillo desconectado · sesión pausada');
                    }
                    if (controller?.state === SESSION_STATE.RUNNING && !connectionPausePromise) {
                        pausedByConnection = true;
                        connectionPausePromise = controller.pause()
                            .catch((error) => logActiveSessionError('connection.pause.error', error))
                            .finally(() => {
                                connectionPausePromise = null;
                                syncPauseUI();
                                if (!viewClosed && connectionLost) voice.say('Rodillo desconectado. Sesión en pausa.');
                            });
                    }
                    syncPauseUI();
                    return;
                }

                if (connectionLost) {
                    connectionLost = false;
                    controller?.debug?.log('connection.restored', {
                        elapsedSeconds: latestTick?.totalElapsedTime || 0,
                        autoResume: pausedByConnection,
                    });
                    if (pausedByConnection) {
                        // Reanudar reenvía el objetivo (ERG) al rodillo recién reconectado.
                        pausedByConnection = false;
                        Promise.resolve(connectionPausePromise)
                            .then(async () => {
                                if (controller?.state !== SESSION_STATE.PAUSED) return;
                                await controller.resume();
                                await wakeLock.acquire();
                            })
                            .catch((error) => logActiveSessionError('connection.resume.error', error))
                            .finally(syncPauseUI);
                        showStagePrompt('Rodillo reconectado · seguimos');
                        voice.say('Rodillo reconectado. Seguimos.');
                    } else {
                        showStagePrompt('Rodillo reconectado · pulsa Reanudar');
                    }
                    syncPauseUI();
                }
                // Un pulso que lleva más de 5 s sin actualizarse no se muestra como si fuera actual.
                const heartRateFresh = Date.now() - (nextState.lastHeartRateUpdateTimestamp || 0) <= 5000;
                ingest({ ...nextState.liveData, heartRate: heartRateFresh ? nextState.liveData.heartRate : 0 });
            });
        }
    }

    /** Si el bloque en curso o el siguiente es una serie: solo ahí se cuenta en voz alta. */
    function touchesSeries() {
        const index = lastBlock?.index ?? 0;
        return planSeries().some((item) => item.blockIndex === index || item.blockIndex === index + 1);
    }

    /** Al cambiar de bloque: cómo ha quedado la serie y qué toca ahora. */
    function announceBlock(block, finished) {
        const isSeries = planSeries().some((item) => item.blockIndex === (block.index ?? 0));
        if (finished) {
            voice.say(seriesEndPhrase({
                record: finished.outcome?.record,
                gap: finished.gap ?? earlyResult?.gap,
                nextIsSeries: isSeries,
                restSeconds: block.duration,
            }));
        } else if (isSeries) {
            voice.say('¡Vamos!');
        }
    }

    /** Avisos a su hora: la serie que viene, la mitad y el último minuto. */
    function speakMoments({ blockElapsedTime: elapsed, blockRemainingTime: remaining }) {
        if (!voice.enabled || !lastBlock) return;
        const index = lastBlock.index ?? 0;
        if (remaining <= 15 && remaining > 4 && elapsed > 2 && !spoken.has('next')) {
            spoken.add('next');
            const next = planSeries().find((item) => item.blockIndex === index + 1);
            if (next) {
                const intensity = (controller?.getAssistState?.().intensity || 100) / 100;
                voice.say(nextSeriesPhrase({
                    number: next.number,
                    total: next.total,
                    seconds: next.duration,
                    watts: Math.round(next.watts * intensity),
                    rivalDate: rivals.get(next.blockIndex)?.date,
                    short: remaining < 11,
                }));
            }
        }
        const moment = seriesMoment(elapsed, remaining);
        if (!moment || spoken.has(moment)) {
            // Se espera un poco: si la mitad de la serie cae justo ahí, va todo en una frase.
            if (earlyResult && elapsed > earlyResult.at + 2 && remaining > 7) {
                voice.say(duelResultPhrase(earlyResult.gap));
                earlyResult = null;
            }
            return;
        }
        spoken.add(moment);
        if (!planSeries().some((item) => item.blockIndex === index)) return;
        voice.say([moment === 'half' ? 'Mitad de la serie.' : 'Último minuto.', earlyResult ? duelResultPhrase(earlyResult.gap) : duelPhrase(duel?.gap)].filter(Boolean).join(' '));
        earlyResult = null;
    }

    /** Series del entrenamiento original: saltar o alargar un bloque no cambia su número. */
    function planSeries() {
        return workoutSeries(expandBlocks(workout?.blocks || []), planFtp);
    }

    function planBlocks() {
        return controller?.getBlocks?.() || expandBlocks(workout?.blocks || []);
    }

    /** Lleva al panel principal el bloque en curso y el siguiente. */
    function syncFocusBlock() {
        if (!lastBlock) return;
        const index = lastBlock.index ?? 0;
        const blocks = planBlocks();
        const series = planSeries();
        const isSeries = (position) => series.some((item) => item.blockIndex === position);
        const next = blocks[index + 1];
        const intensity = (controller?.getAssistState?.().intensity || 100) / 100;
        focusPanel.update({
            block: { type: lastBlock.type, isSeries: isSeries(index) },
            title: blockTitle(lastBlock, index, series),
            next: next && {
                type: next.type,
                isSeries: isSeries(index + 1),
                duration: next.duration,
                title: blockTitle(next, index + 1, series),
                watts: Math.round((Number(getTargetAtTime(next, 0, planFtp).power) || 0) * intensity),
            },
        });
    }

    /** Busca rival para las series desde `from`, con los vatios de la intensidad elegida. */
    function matchRivals(from = 0) {
        for (const index of rivals.keys()) if (index >= from) rivals.delete(index);
        if (visualSettings.duel === false || !renderer?.getDuelGap) return;
        const intensity = (controller?.getAssistState?.().intensity || 100) / 100;
        const found = pickRival(planSeries().map((item) => ({ ...item, watts: item.watts * intensity })), history, planFtp);
        found?.series.forEach((past, index) => { if (index >= from) rivals.set(index, { date: found.date, past }); });
    }

    /** Al cambiar la intensidad, las series que faltan buscan otro rival y la de ahora lo pierde si ya no se le parece. */
    function rematchRivals() {
        if (!lastBlock) return;
        const index = lastBlock.index ?? 0;
        matchRivals(index + 1);
        const now = planSeries().find((item) => item.blockIndex === index);
        const current = rivals.get(index);
        const intensity = (controller?.getAssistState?.().intensity || 100) / 100;
        if (now && current && !comparable({ watts: now.watts * intensity, seconds: now.duration }, current.past)) {
            rivals.delete(index);
            cancelDuel();
        }
        if (!duel && !duels.length) showNextRival(index);
        applyResponsiveLayout();
    }

    /** Empieza el duelo si el bloque es una serie con rival; si no, enseña quién espera en la siguiente. */
    function startDuel(block) {
        const index = block.index ?? 0;
        const found = rivals.get(index);
        if (found) {
            // El rival solo corre lo que duró su serie: si la de hoy es más larga, el duelo acaba antes. Lo arranca el
            // primer tick, que dice por qué segundo va el bloque (al recuperar una sesión puede ir por el final).
            duel = { ...found, index, limit: Math.min(found.past.seconds, block.duration) };
            if (latestTick?.currentBlockIndex === index) updateDuel(latestTick.blockElapsedTime);
        } else if (!duels.length) {
            showNextRival(index);
        }
    }

    function showNextRival(index) {
        const next = planSeries().find((item) => item.blockIndex > index && rivals.has(item.blockIndex));
        if (!next) {
            duelPanel.hide();
            return;
        }
        const { date, past } = rivals.get(next.blockIndex);
        duelPanel.showNext(shortDate(date), `${Math.round(past.watts)} W · ${formatDuration(past.seconds)}`);
    }

    function updateDuel(elapsed) {
        if (!duel) return;
        const starting = duel.elapsed === undefined;
        // Con la serie ya avanzada saldríais igualados sin haberlo corrido: no decidiría nada.
        if (starting && elapsed > duel.limit * 0.1) {
            const { index } = duel;
            cancelDuel();
            if (!duels.length) showNextRival(index);
            applyResponsiveLayout();
            return;
        }
        if (elapsed >= duel.limit) {
            const before = duels.length;
            endDuel();
            if (duels.length > before) earlyResult = { gap: duels.at(-1), at: elapsed };
            return;
        }
        if (starting) duel.startPower = lastPower;
        const point = rivalPoint(duel.past.trace, elapsed, duel.startPower);
        const heartRate = pulseCounts(duel.limit) ? lastHeartRate : null;
        renderer?.update({ duelPower: rivalPower(point, heartRate), duelSeries: duel.index });
        const beats = heartRate && point.heartRate ? Math.round(heartRate - point.heartRate) : null;
        duel.gap = renderer.getDuelGap() ?? 0;
        duel.elapsed = elapsed;
        duelPanel.showGap(shortDate(duel.date), duel.gap, beats === null
            ? `Iba a ${Math.round(point.power)} W`
            : beats === 0 ? 'Mismo pulso' : `Llevas ${Math.abs(beats)} lpm ${beats > 0 ? 'más' : 'menos'}`);
        if (starting) applyResponsiveLayout();
    }

    function cancelDuel() {
        if (!duel) return;
        duel = null;
        renderer?.update({ duelPower: null });
        duelPanel.hide();
    }

    function endDuel() {
        if (!duel) return;
        const { gap, elapsed, limit, date } = duel;
        cancelDuel();
        // Una serie saltada no la gana nadie.
        if (cutShort || !(elapsed >= limit * 0.9)) return;
        duels.push(gap);
        duelPanel.showOutcome(gap, shortDate(date));
    }

    /** Cierra la vuelta en curso, su duelo y su marca. Devuelve { lap, outcome } si era una serie; si no, null. */
    function closeSeries() {
        const before = duels.length;
        const duelled = duel?.index;
        endDuel();
        const lap = lapTracker.close();
        const isSeries = lap?.seconds >= 25 && planSeries().some((item) => item.blockIndex === lap.index);
        const outcome = isSeries ? judgeSeries(lap) : null;
        cutShort = false;
        // Solo el duelo que acaba ahora: el de una serie más larga que la del rival se resolvió a mitad.
        const gap = isSeries && duelled === lap.index && duels.length > before ? duels.at(-1) : null;
        return isSeries ? { lap, outcome, gap } : null;
    }

    /** Compara la serie recién hecha con la del rival y con tus marcas. */
    function judgeSeries(lap) {
        const current = summarizeSeries(controller?.session?.dataPoints, planFtp).findLast((item) => item.blockIndex === lap.index);
        const planned = planSeries().find((item) => item.blockIndex === lap.index);
        // Saltada antes de tiempo no hay marca; el margen es para las muestras que falten en los extremos.
        if (!current || current.seconds < planned.duration * (cutShort ? 1 : 0.95)) return null;
        // La tarjeta y el resumen enseñan la misma media con la que se compara (sin el filtro de los números en vivo).
        lap.avgPower = Math.round(current.watts);
        if (lap.avgTarget) lap.percent = Math.round((lap.avgPower / lap.avgTarget) * 100);
        const record = isDemo ? null : seriesRecord(current, [...history.flatMap((session) => session.series), ...ownSeries]);
        ownSeries.push(current);
        const past = rivals.get(lap.index)?.past;
        if (!record && !past) return null;
        const asPlanned = Math.abs(current.seconds / planned.duration - 1) <= 0.05; // si no, se ha alargado
        const text = record === 'power' ? `Tu mejor serie de ${formatDuration(asPlanned ? planned.duration : Math.round(current.seconds))}`
            : record === 'pulse' ? `Tu pulso más bajo a ${Math.round(current.watts)} W`
                : compareSeries(current, past);
        const outcome = { text, record };
        lapOutcomes.set(lap.index, outcome);
        if (record) celebrateUntil = performance.now() + 7000;
        return outcome;
    }

    function hideSeriesCard() {
        seriesCard.hide();
        applyResponsiveLayout();
    }

    function ingest(data) {
        const target = Math.max(0, Number(currentTarget?.power) || 0);
        const flow = controller?.ingestBikeData(data);
        if (!flow) return;
        const frame = flow.telemetry;
        const power = Math.max(0, frame.display.power || 0);
        const cadence = Math.max(0, frame.display.cadence || 0);
        lastCadence = cadence;
        lastPower = power;
        const hr = frame.display.heartRate;
        actualCadence.textContent = `${Math.round(cadence)} RPM`;
        const hrZone = getHeartRateZone(hr, state.settings.maxHR, state.settings.restingHR);
        container.style.setProperty('--heart', hrZone?.color || '#ff7893');
        // La zona de potencia tiñe el filo del panel principal.
        const zone = powerZone(power, state.settings.ftp);
        container.style.setProperty('--zone', zone.color);
        lastHeartRate = hrReconnecting || frame.quality.heartRate === 'stale' ? null : hr || null;
        focusPanel.update({
            power,
            zone: Number(state.settings.ftp) > 0 ? zone.label : '',
            // Una lectura vieja (pulsómetro cortado) no se enseña como si fuera de ahora.
            heartRate: lastHeartRate,
            heartNote: hrReconnecting || frame.quality.heartRate === 'stale' ? 'Reconectando…' : 'Sin pulso',
        });
        if (flow.sampled !== false) {
            // Las vueltas y el Flow cuentan una muestra por segundo; el resto de paquetes solo refresca los números.
            lapTracker.sample(power, target, latestTick?.blockElapsedTime || 0);
            lastFlow = lastFlow * 0.66 + flow.flow * 0.34;
        }
        const average = lapTracker.average();
        lapAverage.textContent = average ? `MEDIA ${Math.round(average.power)} W` : '';
        combo.textContent = `FLOW ${Math.round(lastFlow * 100)}%`;
        const coaching = getCoachingState({
            power: frame.control.power,
            targetPower: currentTarget?.power,
            cadence: frame.control.cadence,
            targetCadence: currentTarget?.cadence,
            secondsInBlock: latestTick?.blockElapsedTime || 0,
        });
        coach.textContent = coaching.message;
        coach.style.color = coaching.color;
        if (previousCoachStatus !== 'good' && coaching.status === 'good') audio.cue('good');
        if (previousCoachStatus !== 'off' && coaching.status === 'off' && flow.combo === 0) audio.cue('lost');
        previousCoachStatus = coaching.status;
        renderer?.update({
            flow: lastFlow,
            power,
            cadence,
            speed: frame.display.speed || 0,
            targetPower: currentTarget?.power || 0,
            paused: false,
        });
    }

    function showRouteDecision(decision) {
        if (activeDecision || shownDecisions.has(decision.id)) return;
        activeDecision = decision;
        shownDecisions.add(decision.id);
        let remaining = 8;
        decisionTitle.textContent = 'Elige tu ruta · el entrenamiento no cambia';
        decisionCountdown.textContent = `Ruta segura en ${remaining} s`;
        decisionButtons.replaceChildren();
        const routes = [
            ['safe', 'Ruta segura', 'Protege el combo'],
            ['technical', 'Atajo técnico', 'Más precisión · más prestigio'],
            ['scenic', 'Ruta panorámica', 'Exploración y coleccionables'],
        ];
        for (const [choice, label, description] of routes) {
            decisionButtons.appendChild(button({
                text: `${label}\n${description}`,
                styles: { ...compactButtonStyles(), minHeight: '76px', whiteSpace: 'pre-line', color: choice === 'safe' ? colors.success : colors.text },
                events: { click: () => resolveRouteDecision(choice, false) },
            }));
        }
        decisionOverlay.style.display = 'block';
        decisionInterval = setInterval(() => {
            remaining--;
            decisionCountdown.textContent = `Ruta segura en ${Math.max(0, remaining)} s`;
        }, 1000);
        decisionTimeout = setTimeout(() => resolveRouteDecision('safe', true), 8000);
    }

    function resolveRouteDecision(choice, automatic) {
        if (!activeDecision) return;
        const decision = controller?.chooseRoute({
            id: activeDecision.id,
            choice,
            automatic,
            elapsedSeconds: latestTick?.totalElapsedTime || 0,
        });
        clearInterval(decisionInterval);
        clearTimeout(decisionTimeout);
        decisionInterval = null;
        decisionTimeout = null;
        decisionOverlay.style.display = 'none';
        activeDecision = null;
        showStagePrompt(`${routeChoiceLabel(decision?.choice || choice)} seleccionada`);
        renderer?.update({ routeChoice: decision?.choice || choice });
    }

    function showStagePrompt(message) {
        if (promptTimeout) clearTimeout(promptTimeout);
        stagePrompt.textContent = message;
        applyResponsiveLayout(); // en móvil un aviso largo ocupa varias líneas y empuja los botones
        if (visualSettings.hud !== 'hidden') {
            stagePrompt.style.opacity = '1';
            stagePrompt.style.transform = 'translateX(-50%) translateY(0)';
        }
        promptTimeout = setTimeout(() => {
            stagePrompt.style.opacity = '0';
            stagePrompt.style.transform = 'translateX(-50%) translateY(-6px)';
        }, 5200 + Math.min(4000, message.length * 35));
    }

    async function showResult(session) {
        // El entrenamiento puede acabar en una serie: no hay otro bloque que la cierre.
        if (session.status !== 'completed') cutShort = true;
        closeSeries();
        cleanupRuntime();
        controls.style.display = 'none';
        pauseOverlay.style.display = 'none';
        // El HUD de la ruta tapa la parte baja del resumen (y el botón «Ver historial»).
        hud.style.display = 'none';
        await wakeLock.release();
        const result = session.gameResult || {};
        const { gainedXp, progress } = await recordMissionProgress(session);
        audio.cue(session.status === 'completed' ? 'finish' : 'lost');
        if (session.status === 'completed') voice.say('Entrenamiento completado. ¡Buen trabajo!');
        else voice.stop();
        onProgress?.(progress);
        const completed = session.status === 'completed';
        const scored = (session.activeDuration || session.duration || 0) >= 180;
        const intensity = summarizeIntensity(session.dataPoints, state.settings);
        const race = visualSettings.rivals !== false && renderer?.getRaceStatus ? renderer.getRaceStatus() : null;
        card.style.width = 'min(1040px, 94vw)';
        card.replaceChildren(createSessionResult({
            completed,
            scored,
            result,
            intensity,
            progress,
            gainedXp,
            peloton: race ? `${race.rank}º de ${race.total}` : null,
            duels: duels.length ? `${duels.filter((gap) => gap >= 1).length} de ${duels.length}` : null,
            laps: lapTracker.laps.map((lap) => ({ ...lap, outcome: lapOutcomes.get(lap.index) })),
            // Solo tiene sentido valorar una sesión que puntúa; las muy cortas se descartan.
            feedback: scored ? createSessionFeedbackPanel(session) : null,
            // Si la sesión era un test (FTP / CP), el resultado con el botón para aplicarlo.
            testResult: createFitnessTestResultPanel({ workout, session, settings: state.settings }),
            onHistory: () => onCompleted?.(session),
        }));
        briefing.style.display = 'flex';
    }

    cameraButton.addEventListener('click', () => {
        visualSettings.camera = cycleValue(
            visualSettings.camera,
            ['close', 'standard', 'wide'],
        );
        cameraButton.textContent = `CAM · ${cameraLabel(visualSettings.camera)}`;
        cameraSelect.select.value = visualSettings.camera;
        renderer?.setCameraMode?.(visualSettings.camera);
        saveVisualSettings(visualSettings);
    });

    sizeButton.addEventListener('click', () => {
        visualSettings.hudSize = cycleValue(visualSettings.hudSize, ['normal', 'large', 'far']);
        sizeButton.textContent = `TAMAÑO · ${hudSizeLabel(visualSettings.hudSize)}`;
        hudSizeSelect.select.value = visualSettings.hudSize;
        applyResponsiveLayout();
        saveVisualSettings(visualSettings);
    });

    soundButton.addEventListener('click', () => {
        const { enabled } = saveSoundPrefs({ enabled: !getSoundPrefs().enabled });
        soundButton.textContent = `SONIDO · ${enabled ? 'Sí' : 'No'}`;
        ambient.setEnabled(enabled);
        ambient.start();
    });

    voiceButton.addEventListener('click', () => {
        const next = !voice.enabled;
        if (next && !voice.available) {
            showStagePrompt('Este navegador no tiene voz en español');
            return;
        }
        voice.setEnabled(next);
        saveSoundPrefs({ voice: next });
        voiceButton.textContent = `VOZ · ${next ? 'Sí' : 'No'}`;
        voice.say('Voz activada.');
    });

    hudButton.addEventListener('click', () => {
        visualSettings.hud = cycleValue(
            visualSettings.hud,
            ['essential', 'full', 'hidden'],
        );
        hudButton.textContent = `HUD · ${hudLabel(visualSettings.hud)}`;
        hudSelect.select.value = visualSettings.hud;
        applyHudExtras();
        saveVisualSettings(visualSettings);
    });

    function syncPauseUI() {
        const paused = controller?.state === SESSION_STATE.PAUSED;
        pauseButton.textContent = paused ? 'Reanudar' : 'Pausar';
        pauseOverlay.style.display = paused ? 'flex' : 'none';
        pauseReason.textContent = !connectionLost
            ? 'Tu sesión está detenida. El tiempo no corre.'
            : state.connectionState === 'reconnecting' && pausedByConnection
                ? 'Reconectando el rodillo… La sesión seguirá sola al volver.'
                : 'Rodillo desconectado. Reconéctalo y pulsa Reanudar.';
    }

    /** Aviso de reconexión del rodillo o del pulsómetro (el rodillo tiene prioridad). */
    function syncDeviceAlert(appState) {
        const hrManager = appState.heartRateManager;
        const trainerManager = appState.bluetoothManager;
        if (appState.hrConnectionState === 'connected') hrWasConnected = true;
        hrReconnecting = appState.hrConnectionState === 'reconnecting';

        let alert = null;
        if (appState.connectionState === 'reconnecting') {
            alert = { target: 'trainer', text: 'Reconectando rodillo…', offerButton: trainerManager?.needsManualReconnect };
        } else if (connectionLost && appState.connectionState === 'disconnected') {
            alert = { target: 'trainer', text: 'Rodillo desconectado', offerButton: true };
        } else if (hrReconnecting) {
            alert = { target: 'hr', text: 'Reconectando pulsómetro…', offerButton: hrManager?.needsManualReconnect };
        } else if (hrWasConnected && appState.hrConnectionState === 'disconnected' && !hrManager?.isManualDisconnect) {
            alert = { target: 'hr', text: 'Pulsómetro desconectado', offerButton: true };
        }

        deviceAlert.style.display = alert ? 'flex' : 'none';
        if (!alert) {
            deviceAlertTarget = null;
            return;
        }
        if (alert.target !== deviceAlertTarget) {
            deviceAlertTarget = alert.target;
            delete deviceAlertButton.dataset.scan;
            deviceAlertButton.disabled = false;
        }
        deviceAlertText.textContent = alert.text;
        const label = alert.target === 'trainer' ? 'rodillo' : 'pulsómetro';
        deviceAlertButton.textContent = deviceAlertButton.dataset.scan ? `Buscar ${label}` : `Reconectar ${label}`;
        deviceAlertButton.style.display = alert.offerButton ? '' : 'none';
    }

    // Primer clic: reconectar con el mismo dispositivo (sin selector). Si falla, el siguiente
    // clic abre el selector: requestDevice exige un gesto reciente y no puede ir tras otra espera.
    deviceAlertButton.addEventListener('click', async () => {
        const manager = deviceAlertTarget === 'trainer' ? state.bluetoothManager : state.heartRateManager;
        if (!manager || deviceAlertButton.disabled) return;
        const useScan = Boolean(deviceAlertButton.dataset.scan);
        deviceAlertButton.disabled = true;
        deviceAlertButton.textContent = 'Conectando…';
        try {
            await (useScan ? manager.scan() : manager.reconnect());
            delete deviceAlertButton.dataset.scan;
        } catch (error) {
            if (error?.name !== 'NotFoundError') deviceAlertButton.dataset.scan = 'true';
            showStagePrompt(useScan ? 'No se encontró el dispositivo' : 'No responde · pulsa «Buscar» para elegirlo');
        } finally {
            deviceAlertButton.disabled = false;
            syncDeviceAlert(state);
        }
    });

    const togglePause = async () => {
        if (!controller) return;
        pausedByConnection = false;
        if (controller.state === SESSION_STATE.RUNNING) {
            await controller.pause();
            await wakeLock.release();
        } else if (controller.state === SESSION_STATE.PAUSED) {
            await controller.resume();
            await wakeLock.acquire();
        }
        syncPauseUI();
    };
    pauseButton.addEventListener('click', togglePause);

    // Atajos de teclado (como en Zwift): espacio pausa, +/− intensidad, E ERG, M sonido, C cámara, H información.
    const handleKeydown = (event) => {
        if (event.target?.closest?.('input, select, textarea') || event.ctrlKey || event.metaKey || event.altKey) return;
        const running = controller?.state === SESSION_STATE.RUNNING || controller?.state === SESSION_STATE.PAUSED;
        const key = event.key.toLowerCase();
        const actions = {
            ' ': () => !pauseButton.disabled && pauseButton.click(),
            '+': () => nudgeIntensity(5),
            '=': () => nudgeIntensity(5),
            '-': () => nudgeIntensity(-5),
            e: () => running && toggleErg(!(controller.getAssistState?.().ergEnabled ?? true)),
            m: () => soundButton.click(),
            c: () => cameraButton.click(),
            h: () => hudButton.click(),
        };
        if (!actions[key]) return;
        event.preventDefault();
        actions[key]();
        revealChrome();
    };
    document.addEventListener('keydown', handleKeydown);

    // Mandos Zwift Play: lo mismo sin soltar el manillar. La voz confirma, para no tener que mirar.
    const pads = state.zwiftPlayManager;
    const padIntensity = (delta) => {
        const applied = nudgeIntensity(delta);
        if (applied !== null) voice.say(`Intensidad ${applied} por ciento.`);
    };
    const padControls = createPadControls({
        choosing: () => Boolean(activeDecision),
        actions: {
            up: () => padIntensity(5),
            down: () => padIntensity(-5),
            pause: () => !pauseButton.disabled && togglePause(),
            extend: () => extendBlock(60),
            skipHint: () => controller?.state === SESSION_STATE.RUNNING && showStagePrompt('Mantén A para saltar el bloque'),
            skip: skipBlock,
            route: (index) => decisionButtons.children[index]?.click(),
        },
    });
    if (pads) pads.onButton = padControls.handle;
    let padCount = pads?.sessions.length || 0;
    const unsubscribePads = pads && subscribeToState?.(() => {
        const count = pads.sessions.length;
        if (count === padCount) return;
        padControls.reset();
        if (count > padCount) showStagePrompt(PAD_HELP);
        else if (pads.lost.size) showStagePrompt('Mando desconectado · reconectando');
        padCount = count;
    });
    resumeBig.addEventListener('click', togglePause);
    finishButton.addEventListener('click', () => {
        if (finishButton.dataset.confirmFinish === 'true') {
            if (finishConfirmTimeout) clearTimeout(finishConfirmTimeout);
            controller?.finish({ status: 'abandoned' });
            return;
        }
        finishButton.dataset.confirmFinish = 'true';
        finishButton.textContent = 'Confirmar fin';
        finishConfirmTimeout = setTimeout(() => {
            finishButton.dataset.confirmFinish = 'false';
            finishButton.textContent = 'Finalizar';
        }, 4000);
    });
    const handleStartError = (error) => {
        logActiveSessionError('view.start.error', error);
        briefing.style.display = '';
        pauseButton.disabled = true;
        finishButton.disabled = true;
        showStagePrompt(error.message || 'No se pudo arrancar el rodillo');
    };
    startButton.addEventListener('click', () => startMission({ resume: false }).catch(handleStartError));
    resumeButton?.addEventListener('click', () => startMission({ resume: true }).catch(handleStartError));

    // Si llegamos desde la pantalla de preparación, arrancamos sin repetir el briefing.
    if (state.expeditionLaunch) {
        briefing.style.display = 'none';
        // El router puede renderizar la vista dos veces seguidas: solo la que sigue en el DOM arranca.
        setTimeout(() => {
            const launch = state.expeditionLaunch;
            if (!container.isConnected || !launch) return;
            state.expeditionLaunch = null;
            startMission(launch).catch(handleStartError);
        }, 0);
    }

    const handleVisibility = async () => {
        if (document.visibilityState === 'hidden') {
            hiddenAt = Date.now();
            controller?.debug?.log('document.hidden', { at: hiddenAt });
            return;
        }
        const wasAway = hiddenAt && Date.now() - hiddenAt > 3000;
        controller?.debug?.log('document.visible', {
            awayMs: hiddenAt ? Date.now() - hiddenAt : 0,
            wasAway,
            controllerState: controller?.state,
        });
        hiddenAt = null;
        if (wasAway && controller?.state === SESSION_STATE.RUNNING) {
            controller.debug?.log('visibility.auto_pause', { reason: 'hidden_more_than_3s' });
            await controller.pause();
            await wakeLock.release();
            syncPauseUI();
        }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    function cleanupRuntime() {
        controller?.debug?.log('view.cleanup_runtime', { controllerState: controller?.state });
        if (demoInterval) clearInterval(demoInterval);
        if (promptTimeout) clearTimeout(promptTimeout);
        if (finishConfirmTimeout) clearTimeout(finishConfirmTimeout);
        if (decisionTimeout) clearTimeout(decisionTimeout);
        if (decisionInterval) clearInterval(decisionInterval);
        if (unsubscribe) unsubscribe();
        deviceAlert.style.display = 'none';
        clearTimeout(seriesCardTimeout);
        demoInterval = null;
        promptTimeout = null;
        finishConfirmTimeout = null;
        decisionTimeout = null;
        decisionInterval = null;
        unsubscribe = null;
    }

    container.cleanup = () => {
        viewClosed = true;
        document.removeEventListener('keydown', handleKeydown);
        unsubscribePads?.();
        padControls.reset();
        if (pads?.onButton === padControls.handle) pads.onButton = null; // otra vista puede haberlos tomado ya
        container.removeEventListener('pointermove', revealChrome);
        container.removeEventListener('pointerdown', revealChrome);
        clearTimeout(chromeTimer);
        cancelAnimationFrame(ambienceFrame);
        container.removeEventListener('pointerdown', startAmbient);
        ambient.stop();
        cleanupRuntime();
        controller?.destroy();
        renderer?.destroy();
        document.removeEventListener('visibilitychange', handleVisibility);
        removeSessionDebugHooks();
        window.removeEventListener('resize', applyResponsiveLayout);
        bottomObserver?.disconnect();
        wakeLock.release();
        audio.destroy();
        voice.stop();
    };
    return container;
}

// Zonas de potencia de Coggan sobre el FTP, con el color de cada una (mismos tonos que el perfil del entrenamiento).
function powerZone(power, ftp) {
    const ratio = ftp > 0 ? power / ftp : 0;
    const zones = [
        [0.55, 'Z1', '#7e9bb4'],
        [0.75, 'Z2', '#5cc8ff'],
        [0.9, 'Z3', '#4fcf9a'],
        [1.05, 'Z4', '#f2cc4a'],
        [1.2, 'Z5', '#ff9a3c'],
        [Infinity, 'Z6', '#ff5a4d'],
    ];
    const [, label, color] = zones.find(([limit]) => ratio < limit);
    return { label, color };
}

function compactButtonStyles() {
    return {
        minHeight: '42px',
        padding: '10px 16px',
        borderRadius: '3px',
        border: '1px solid rgba(255,255,255,.12)',
        background: 'linear-gradient(180deg, rgba(22,32,38,.82), rgba(7,12,17,.86))',
        backdropFilter: 'blur(12px)',
        color: colors.text,
        cursor: 'pointer',
        fontFamily: "'Barlow', sans-serif",
        fontSize: '12px',
        fontWeight: 700,
        letterSpacing: '.1em',
        textTransform: 'uppercase',
    };
}

function briefingStat(label, value) {
    return div({
        styles: {
            padding: '11px 12px',
            borderRadius: '13px',
            background: 'rgba(255,255,255,.055)',
            border: '1px solid rgba(255,255,255,.08)',
        },
        children: [
            createElement('span', {
                text: label,
                styles: {
                    display: 'block',
                    color: 'rgba(255,255,255,.42)',
                    fontSize: '10px',
                    fontWeight: 800,
                    letterSpacing: '1px',
                },
            }),
            createElement('strong', {
                text: value,
                styles: { display: 'block', marginTop: '4px', fontSize: typography.sizes.sm },
            }),
        ],
    });
}

function configSelect(label, options, selectedValue) {
    const select = createElement('select', {
        attrs: { 'aria-label': label },
        styles: {
            width: '100%',
            minHeight: '42px',
            marginTop: '6px',
            padding: '0 10px',
            borderRadius: '11px',
            border: '1px solid rgba(255,255,255,.12)',
            background: 'rgba(5,12,16,.82)',
            color: '#fff',
            fontWeight: 700,
        },
        children: options.map(([value, text]) => createElement('option', {
            text,
            attrs: { value, selected: value === selectedValue },
        })),
    });
    return {
        select,
        wrapper: div({
            styles: {
                padding: '10px 12px',
                borderRadius: '13px',
                background: 'rgba(255,255,255,.045)',
            },
            children: [
                createElement('span', {
                    text: label,
                    styles: { color: 'rgba(255,255,255,.5)', fontSize: typography.sizes.xs },
                }),
                select,
            ],
        }),
    };
}

function getStagePrompt(blockType) {
    const prompts = {
        warmup: 'Alcanza al guía y entra en ritmo',
        steady: 'Mantén el grupo · encuentra tu Flow',
        interval: 'Ataque en el puerto · no pierdas al rival',
        ramp: 'La cima está cerca · aumenta el esfuerzo',
        rest: 'Descenso de recuperación · suelta las piernas',
        cooldown: 'Regresa al valle · misión casi completada',
    };
    return prompts[blockType] || 'Mantén el objetivo y avanza';
}

function cameraLabel(camera) {
    return {
        close: 'Cercana',
        standard: 'Dinámica',
        wide: 'Panorámica',
    }[camera] || 'Dinámica';
}

function hudLabel(hud) {
    return {
        essential: 'Esencial',
        full: 'Completo',
        hidden: 'Inmersivo',
    }[hud] || 'Esencial';
}

function hudSizeLabel(size) {
    return { normal: 'Normal', large: 'Grande', far: 'Lejos' }[size] || 'Normal';
}

// Factor de zoom del HUD: crece con la ventana (sin bajar nunca de 1, así móvil y portátil quedan igual) y cada
// tamaño fija el ancho de referencia y el tope. A 1920×1080: Normal ×1.3, Grande ×1.5, Lejos ×1.75.
function hudScale(size) {
    const { reference, max } = {
        normal: { reference: 1450, max: 1.3 },
        large: { reference: 1280, max: 1.5 },
        far: { reference: 1097, max: 1.75 },
    }[size] || { reference: 1450, max: 1.3 };
    const fit = Math.min(window.innerWidth / reference, window.innerHeight / (reference * 0.5625));
    return Math.round(Math.min(max, Math.max(1, fit)) * 100) / 100;
}

function cycleValue(current, values) {
    const index = values.indexOf(current);
    return values[(index + 1) % values.length];
}

function routeChoiceLabel(choice) {
    return { safe: 'Ruta segura', technical: 'Atajo técnico', scenic: 'Ruta panorámica' }[choice] || 'Ruta segura';
}
