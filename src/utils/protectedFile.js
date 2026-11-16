import { useEffect, useState } from 'react';
import api from '../services/api';

// File upload (foto bukti proctoring, materi, jawaban mahasiswa) tidak lagi publik:
// backend meminta header Authorization. <img src>/<a href> tidak bisa mengirim header,
// jadi file diambil lewat axios sebagai blob lalu ditampilkan lewat object URL.

const normalize = (p) => `/${String(p || '').replace(/^\/+/, '')}`;

export async function fetchProtectedBlob(path) {
  const res = await api.get(normalize(path), { responseType: 'blob' });
  return res.data;
}

const filenameOf = (path) => String(path || '').split('/').pop() || 'file';

// Buka file di tab baru (gambar/PDF) atau unduh (dokumen lain). Tab kosong dibuka
// SINKRON dulu agar tidak diblokir popup-blocker, lalu diarahkan setelah file siap.
export async function openProtectedFile(path) {
  const win = window.open('', '_blank');
  try {
    const blob = await fetchProtectedBlob(path);
    const url = URL.createObjectURL(blob);
    const viewable = /^(image\/|application\/pdf)/.test(blob.type);
    if (viewable && win) {
      win.location.href = url;
    } else {
      if (win) win.close();
      const a = document.createElement('a');
      a.href = url;
      a.download = filenameOf(path);
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000);
  } catch (err) {
    if (win) win.close();
    window.alert('File tidak dapat dibuka. Sesi Anda mungkin telah berakhir atau Anda tidak memiliki akses.');
  }
}

// Untuk thumbnail: mengembalikan { src, failed }.
export function useProtectedImage(path) {
  const [state, setState] = useState({ src: null, failed: false });
  useEffect(() => {
    if (!path) return undefined;
    let url = null;
    let cancelled = false;
    fetchProtectedBlob(path)
      .then((blob) => {
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setState({ src: url, failed: false });
      })
      .catch(() => { if (!cancelled) setState({ src: null, failed: true }); });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path]);
  return state;
}
