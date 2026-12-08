// 우리 반 월드컵 — 효과음(파일 없이 브라우저에서 바로 만든 소리)
//
// 선생님 화면에서만 씁니다(학생 기기 여러 대에서 동시에 울리면 시끄러우니까).
// 켜기/끄기는 브라우저에 저장해서 다음에도 그대로.

export const SOUND_KEY = 'class-wc-sound';

// 소리 모양: [주파수(Hz), 시작(초), 길이(초), 파형, 크기]
export const SOUNDS = Object.freeze({
  pick: [[660, 0, 0.09, 'triangle', 0.25], [990, 0.08, 0.16, 'triangle', 0.25]],
  tick: [[880, 0, 0.06, 'square', 0.08]],
  reveal: [[523, 0, 0.12, 'triangle', 0.22], [659, 0.1, 0.12, 'triangle', 0.22], [784, 0.2, 0.22, 'triangle', 0.22]],
  bye: [[784, 0, 0.1, 'sine', 0.2], [1047, 0.09, 0.2, 'sine', 0.2]],
  final: [[392, 0, 0.18, 'sawtooth', 0.12], [392, 0.2, 0.18, 'sawtooth', 0.12], [392, 0.4, 0.18, 'sawtooth', 0.12], [523, 0.62, 0.5, 'sawtooth', 0.14]],
  fanfare: [
    [523, 0, 0.14, 'triangle', 0.25], [659, 0.14, 0.14, 'triangle', 0.25], [784, 0.28, 0.14, 'triangle', 0.25],
    [1047, 0.44, 0.5, 'triangle', 0.28], [784, 0.44, 0.5, 'sine', 0.15], [1319, 0.98, 0.6, 'triangle', 0.22],
  ],
});

/**
 * @param {{ storage?: {get,set}, AudioCtx?: typeof AudioContext|null }} [o]
 */
export function createSound({ storage = null, AudioCtx = globalThis.AudioContext ?? globalThis.webkitAudioContext ?? null } = {}) {
  let enabled = storage?.get(SOUND_KEY) !== 'off';
  let ctx = null;

  function audio() {
    if (!AudioCtx) return null;
    try {
      if (!ctx) ctx = new AudioCtx();
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return ctx;
    } catch { return null; }
  }

  return {
    get enabled() { return enabled; },
    get supported() { return Boolean(AudioCtx); },
    setEnabled(on) {
      enabled = Boolean(on);
      storage?.set(SOUND_KEY, enabled ? 'on' : 'off');
      return enabled;
    },
    /** 소리 내기 → 실제로 냈으면 true (꺼져 있거나 못 내면 false, 오류는 내지 않음) */
    play(name) {
      const notes = SOUNDS[name];
      if (!enabled || !notes) return false;
      const ac = audio();
      if (!ac) return false;
      try {
        const t0 = ac.currentTime + 0.01;
        for (const [freq, start, dur, type, vol] of notes) {
          const osc = ac.createOscillator();
          const gain = ac.createGain();
          osc.type = type;
          osc.frequency.value = freq;
          gain.gain.setValueAtTime(0.0001, t0 + start);
          gain.gain.exponentialRampToValueAtTime(vol, t0 + start + 0.015);
          gain.gain.exponentialRampToValueAtTime(0.0001, t0 + start + dur);
          osc.connect(gain).connect(ac.destination);
          osc.start(t0 + start);
          osc.stop(t0 + start + dur + 0.05);
        }
        return true;
      } catch { return false; }
    },
  };
}
