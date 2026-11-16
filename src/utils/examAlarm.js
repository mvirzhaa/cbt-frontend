/**
 * Buzzer ujian (WebAudio, tanpa file audio). Dipakai TakeExam saat mahasiswa berpindah
 * tab/jendela. Dua hal penting:
 *  - AudioContext harus "dibuka" (unlockExamAlarm) dari gestur pengguna — dipanggil saat
 *    mahasiswa menekan "Setuju & Mulai" — kalau tidak, browser menolak bunyi otomatis.
 *  - Bunyi DIJADWALKAN di muka (bukan setInterval): tab latar belakang di-throttle browser,
 *    tapi audio yang sudah terjadwal tetap berbunyi walau tabnya tersembunyi.
 */
let ctx = null;
let nodes = [];
let startedAt = 0;
let stopTimer = null;

const getCtx = () => {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
  }
  return ctx;
};

export function unlockExamAlarm() {
  try {
    const c = getCtx();
    if (c && c.state === 'suspended') c.resume();
  } catch (_) { /* best-effort */ }
}

function silence() {
  nodes.forEach((n) => { try { n.stop(); } catch (_) { /* sudah berhenti */ } });
  nodes = [];
  startedAt = 0;
}

/** Bunyikan sirine dua nada (880/660 Hz) hingga stopExamAlarm(), maksimum maxSeconds. */
export function startExamAlarm({ maxSeconds = 60 } = {}) {
  try {
    const c = getCtx();
    if (!c) return;
    if (c.state === 'suspended') c.resume();
    if (startedAt) return; // sudah berbunyi
    if (stopTimer) { clearTimeout(stopTimer); stopTimer = null; }
    startedAt = Date.now();

    const gain = c.createGain();
    gain.gain.value = 0.5;
    gain.connect(c.destination);

    const t0 = c.currentTime + 0.02;
    const beep = 0.25;
    const count = Math.ceil(maxSeconds / beep);
    for (let i = 0; i < count; i += 1) {
      const osc = c.createOscillator();
      osc.type = 'square';
      osc.frequency.value = i % 2 === 0 ? 880 : 660;
      osc.connect(gain);
      osc.start(t0 + i * beep);
      osc.stop(t0 + i * beep + beep * 0.9);
      nodes.push(osc);
    }
  } catch (_) { /* best-effort */ }
}

/** Hentikan sirine; minMs memastikan pindah tab sangat singkat pun tetap terdengar jelas. */
export function stopExamAlarm({ minMs = 3000 } = {}) {
  if (!startedAt) return;
  const wait = Math.max(0, minMs - (Date.now() - startedAt));
  if (stopTimer) clearTimeout(stopTimer);
  stopTimer = setTimeout(() => { stopTimer = null; silence(); }, wait);
}
