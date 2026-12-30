/**
 * VoiceCoach - Voz que acompaña la sesión, con el sintetizador del navegador (sin archivos ni red).
 *
 * Solo habla si hay una voz en español: con otra, el texto no se entiende. Lo último que se dice corta lo anterior,
 * porque un aviso atrasado estorba más que ayuda.
 */

/** Mejor voz para el español: de España y del propio equipo (las de red llegan tarde a un «tres, dos, uno»). */
export function pickVoice(voices) {
    const score = (voice) => (/^es[-_]ES/i.test(voice.lang) ? 1 : 0) + (voice.localService ? 2 : 0);
    return (voices || []).filter((voice) => /^es\b/i.test(voice.lang.replace('_', '-')))
        .sort((a, b) => score(b) - score(a))[0] || null;
}

export class VoiceCoach {
    constructor({ enabled = true, volume = 1, onSpeaking = () => {}, synth = globalThis.speechSynthesis } = {}) {
        this.enabled = enabled;
        this.volume = Math.max(0, Math.min(1, volume));
        this.onSpeaking = onSpeaking;
        this.synth = synth;
        this.current = null;
        synth?.getVoices(); // la lista carga en segundo plano: pedirla ya la deja lista para la primera frase
    }

    get available() {
        return Boolean(pickVoice(this.synth?.getVoices()));
    }

    say(text, { rate = 1.05 } = {}) {
        if (!this.enabled || !text || !this.volume) return;
        const voice = pickVoice(this.synth?.getVoices());
        if (!voice) return;
        this.stop();
        const utterance = new globalThis.SpeechSynthesisUtterance(text);
        Object.assign(utterance, { voice, lang: voice.lang, rate, volume: this.volume });
        const done = () => {
            if (this.current !== utterance) return; // ya la ha cortado otra
            this.current = null;
            this.onSpeaking(false);
        };
        utterance.onend = done;
        utterance.onerror = done;
        this.current = utterance;
        this.onSpeaking(true);
        this.synth.speak(utterance);
    }

    stop() {
        if (!this.current) return;
        this.current = null;
        this.synth.cancel();
        this.onSpeaking(false);
    }

    setEnabled(enabled) {
        this.enabled = Boolean(enabled);
        if (!this.enabled) this.stop();
    }
}

const plural = (count, one, many) => `${count === 1 ? 'un' : count} ${count === 1 ? one : many}`;

/** «20 minutos», «un minuto y 30 segundos» */
export function spokenDuration(seconds) {
    const total = Math.round(seconds);
    const minutes = Math.floor(total / 60);
    const rest = total % 60;
    return [minutes && plural(minutes, 'minuto', 'minutos'), rest && plural(rest, 'segundo', 'segundos')].filter(Boolean).join(' y ');
}

/** Aviso de la serie que viene. `short` cuando apenas hay descanso para decirlo. */
export function nextSeriesPhrase({ number, total, seconds, watts, rivalDate = null, short = false }) {
    const name = number === total && total > 1 ? 'Última serie' : `Serie ${number} de ${total}`;
    if (short) return `${name}.`;
    const rival = rivalDate
        ? ` Tu rival, tú el ${new Date(rivalDate).toLocaleDateString('es-ES', { day: 'numeric', month: 'long' })}.`
        : '';
    return `Prepárate. ${name}: ${spokenDuration(seconds)}${watts ? ` a ${watts} vatios` : ''}.${rival}`;
}

/** Cómo va el duelo; null si no hay. */
export function duelPhrase(gap) {
    if (!Number.isFinite(gap)) return null;
    if (Math.abs(gap) < 1) return 'Vais igualados.';
    const metres = plural(Math.round(Math.abs(gap)), 'metro', 'metros');
    return gap > 0 ? `Le sacas ${metres} a tu rival.` : `Tu rival te saca ${metres}.`;
}

/** Quién ha ganado el duelo. */
export function duelResultPhrase(gap) {
    return gap >= 1 ? '¡Has ganado el duelo!' : gap <= -1 ? 'Esta vez gana tu rival.' : 'Empate con tu rival.';
}

/** Fin de una serie: récord o duelo, y lo que viene. */
export function seriesEndPhrase({ record = null, gap = null, nextIsSeries = false, restSeconds = 0 }) {
    const result = record === 'power' ? '¡Récord! Tu mejor serie.'
        : record === 'pulse' ? '¡Récord! Tu pulso más bajo a estos vatios.'
            : Number.isFinite(gap) ? duelResultPhrase(gap) : 'Serie hecha.';
    if (nextIsSeries) return `${result} ¡Seguimos!`;
    return restSeconds >= 20 ? `${result} Recupera ${spokenDuration(restSeconds)}.` : result;
}

/**
 * Lo que toca decir en este instante de una serie, o null: { key, kind: 'half' | 'last' }.
 * Con margen de 3 s: si se llega tarde (sesión recuperada, bloque alargado) no se dice a destiempo.
 */
export function seriesMoment(elapsed, remaining) {
    const duration = elapsed + remaining;
    if (duration >= 180 && remaining <= 60 && remaining > 57) return 'last';
    if (duration >= 240 && elapsed >= duration / 2 && elapsed < duration / 2 + 3) return 'half';
    return null;
}
