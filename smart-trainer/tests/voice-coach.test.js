import { describe, expect, it, vi } from 'vitest';
import { VoiceCoach, duelPhrase, nextSeriesPhrase, pickVoice, seriesEndPhrase, seriesMoment, spokenDuration } from '../src/game/VoiceCoach.js';

const VOICES = [
    { lang: 'en-US', localService: true },
    { lang: 'es-ES', localService: false },
    { lang: 'es_MX', localService: true },
    { lang: 'es-ES', localService: true, name: 'buena' },
];

describe('voz', () => {
    it('elige la de España que está en el equipo y nunca una de otro idioma', () => {
        expect(pickVoice(VOICES).name).toBe('buena');
        expect(pickVoice([VOICES[0]])).toBeNull();
        expect(pickVoice([{ lang: 'est-EE' }])).toBeNull();
        expect(pickVoice(undefined)).toBeNull();
    });

    it('lo último corta lo anterior y el ambiente vuelve al terminar', () => {
        vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(text) { this.text = text; } });
        const synth = { getVoices: () => VOICES, speak: vi.fn(), cancel: vi.fn() };
        const speaking = [];
        const voice = new VoiceCoach({ synth, onSpeaking: (value) => speaking.push(value) });
        voice.say('tres');
        voice.say('dos');
        const [first, second] = synth.speak.mock.calls.map(([utterance]) => utterance);
        first.onend(); // el aviso de la cortada llega tarde
        expect(speaking.at(-1)).toBe(true);
        second.onend();
        expect(speaking.at(-1)).toBe(false);
        voice.setEnabled(false);
        voice.say('uno');
        expect(synth.speak).toHaveBeenCalledTimes(2);
        vi.unstubAllGlobals();
    });

    it('sin sintetizador no falla', () => {
        const voice = new VoiceCoach({ synth: null });
        voice.say('hola');
        expect(voice.available).toBe(false);
    });
});

describe('frases', () => {
    it('duraciones y series', () => {
        expect(spokenDuration(1200)).toBe('20 minutos');
        expect(spokenDuration(90)).toBe('un minuto y 30 segundos');
        expect(nextSeriesPhrase({ number: 1, total: 2, seconds: 1200, watts: 200, rivalDate: '2026-12-17T10:00:00Z' }))
            .toBe('Prepárate. Serie 1 de 2: 20 minutos a 200 vatios. Tu rival, tú el 17 de diciembre.');
        expect(nextSeriesPhrase({ number: 3, total: 3, seconds: 60, short: true })).toBe('Última serie.');
    });

    it('duelo y final de serie', () => {
        expect(duelPhrase(undefined)).toBeNull();
        expect(duelPhrase(0.4)).toBe('Vais igualados.');
        expect(duelPhrase(-1.2)).toBe('Tu rival te saca un metro.');
        expect(seriesEndPhrase({ gap: 5, restSeconds: 300 })).toBe('¡Has ganado el duelo! Recupera 5 minutos.');
        expect(seriesEndPhrase({ record: 'power', gap: -3, nextIsSeries: true })).toBe('¡Récord! Tu mejor serie. ¡Seguimos!');
        expect(seriesEndPhrase({})).toBe('Serie hecha.');
    });

    it('la mitad y el último minuto solo a su hora', () => {
        expect(seriesMoment(601, 599)).toBe('half');
        expect(seriesMoment(700, 500)).toBeNull();
        expect(seriesMoment(1141, 59)).toBe('last');
        expect(seriesMoment(1170, 30)).toBeNull();
        expect(seriesMoment(30, 30)).toBeNull();
    });
});
