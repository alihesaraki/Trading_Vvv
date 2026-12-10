import { log } from '../core/bootstrap.js';
/* ---------- Alerts UI: notification sounds (Web Audio, no asset files) ----------
   Browsers keep audio locked until a user gesture, so the context is created and resumed on the first pointer/key press;
   before that a sound is silently skipped (the toast still shows). Each preset is a list of short tones. */
const ALERT_SOUND_VOLUME = 0.1, ALERT_SOUND_ATTACK_SEC = 0.01, ALERT_SOUND_SILENCE = 0.0001, ALERT_SOUND_TAIL_SEC = 0.02;
export const ALERT_SOUND_LABELS = { chime: 'Chime', beep: 'Double beep', bell: 'Bell', alarm: 'Alarm', pulse: 'Pulse' };
export const DEFAULT_ALERT_SOUND = 'chime';
/* tone: frequency (Hz), start (s after the sound begins), duration (s), waveform, relative loudness */
const ALERT_SOUND_PRESETS = {
    chime: [{ freq: 880, at: 0, dur: 0.25 }, { freq: 1318, at: 0.14, dur: 0.45 }],
    beep: [{ freq: 1046, at: 0, dur: 0.16 }, { freq: 1046, at: 0.25, dur: 0.16 }],
    bell: [{ freq: 660, at: 0, dur: 0.9, type: 'triangle' }, { freq: 1320, at: 0, dur: 0.5, gain: 0.5 }],
    alarm: [0, 0.22, 0.44, 0.66].map((at, i) => ({ freq: i % 2 ? 988 : 740, at, dur: 0.18, type: 'square', gain: 0.5 })),
    pulse: [0, 0.18, 0.36].map(at => ({ freq: 520, at, dur: 0.12 })),
};
let alertAudio = null;
export function unlockAlertAudio() {
    try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        if (!alertAudio) alertAudio = new Ctx();
        if (alertAudio.state === 'suspended') alertAudio.resume().catch(err => log.warn('alert-audio', err));
    }
    catch (err) { log.warn('alert-audio', err); }
}
for (const type of ['pointerdown', 'keydown']) addEventListener(type, unlockAlertAudio, { passive: true });
function playAlertTone(tone, origin) {
    const start = origin + tone.at, level = ALERT_SOUND_VOLUME * (tone.gain || 1);
    const osc = alertAudio.createOscillator(), gain = alertAudio.createGain();
    osc.type = tone.type || 'sine'; osc.frequency.value = tone.freq;
    gain.gain.setValueAtTime(ALERT_SOUND_SILENCE, start); /* short ramps avoid clicks */
    gain.gain.exponentialRampToValueAtTime(level, start + ALERT_SOUND_ATTACK_SEC);
    gain.gain.exponentialRampToValueAtTime(ALERT_SOUND_SILENCE, start + tone.dur);
    osc.connect(gain).connect(alertAudio.destination);
    osc.start(start); osc.stop(start + tone.dur + ALERT_SOUND_TAIL_SEC);
}
export function playAlertSound(soundId) {
    try {
        if (!alertAudio || alertAudio.state !== 'running') return;
        const preset = ALERT_SOUND_PRESETS[soundId] || ALERT_SOUND_PRESETS[DEFAULT_ALERT_SOUND];
        for (const tone of preset) playAlertTone(tone, alertAudio.currentTime);
    }
    catch (err) { log.warn('alert-sound', err); }
}
