import { useEffect, useState } from 'react';
import { getRoleKind, consumePendingDestination } from '../utils/auth.utils';

/**
 * Penerima SSO dari LMS (fe-ucl). LMS sudah menukar token via tias-backend -> cbt-api
 * (lihat CbtAuthController di tias-backend) dan mengirim token CBT yang sudah valid lewat
 * `?token=`. Kita hanya membaca payload JWT (userId/email/role) untuk mengisi state lokal
 * yang sama seperti login manual — verifikasi signature tetap dilakukan server-side oleh
 * cbt-api pada setiap panggilan API berikutnya, jadi decode di sini murni utk populate UI.
 */
function decodeJwtPayload(token) {
  try {
    const base64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(base64));
  } catch (_) {
    return null;
  }
}

export default function SsoCallback() {
  const [error, setError] = useState(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('token');
    const returnTo = params.get('returnTo');
    const targetParam = params.get('target');
    const examId = params.get('exam_id');
    // Data awal form "Buat Ujian" dari UCL LMS (mata kuliah, judul, deskripsi). Disimpan di
    // sessionStorage (bukan dibawa di URL tujuan) lalu dikonsumsi sekali oleh CreateExam.
    const clip = (v, n) => (v || '').toString().slice(0, n);
    const prefill = {
      kode_mk: clip(params.get('kode_mk'), 50).trim(),
      nama_mk: clip(params.get('nama_mk'), 255).trim(),
      nama_ujian: clip(params.get('nama_ujian'), 255),
      deskripsi: clip(params.get('deskripsi'), 2000),
    };

    // Buang query string dari address bar secepatnya, apa pun hasilnya.
    window.history.replaceState({}, '', window.location.pathname);

    // Dipakai DashboardLayout utk tombol "Kembali ke LMS" — tanpa ini dosen/mahasiswa
    // yang masuk lewat tab baru dari LMS tidak punya jalan balik sama sekali.
    if (returnTo) {
      try { sessionStorage.setItem('lms_return_url', returnTo); } catch (_) { /* noop */ }
    }

    if (!token) {
      setError('Token SSO tidak ditemukan.');
      return;
    }

    const payload = decodeJwtPayload(token);
    if (!payload?.role || !payload?.email) {
      setError('Token SSO tidak valid.');
      return;
    }

    localStorage.setItem('token', token);
    localStorage.setItem('role', payload.role);
    localStorage.setItem('email', payload.email);
    localStorage.setItem('nama', payload.email);

    // BASE_URL (dari vite.config.js `base`) mengandung prefix deployment (mis. "/cbt/")
    // — wajib dipakai karena ini navigasi absolut dari root domain, bukan lewat router.
    const base = import.meta.env.BASE_URL;
    const roleKind = getRoleKind(payload.role);

    // Kalau tadi dilempar ke sini oleh RouteGuards (sesi kosong -- khas dibuka lewat
    // Safe Exam Browser, lihat savePendingDestination()), itu lebih spesifik daripada
    // allowlist target= di bawah (bawa ?token=... exam tertentu, bukan cuma "ke halaman
    // take-exam secara umum") -- menang duluan kalau ada.
    const pendingDestination = consumePendingDestination(base);

    if (targetParam === 'create-exam' && roleKind === 'lecturer') {
      try { sessionStorage.setItem('cbt_prefill_exam', JSON.stringify(prefill)); } catch (_) { /* noop */ }
    }

    // `target` cuma boleh diambil dari allowlist tetap (bukan path bebas dari query) —
    // menghindari open-redirect lewat link SSO yang dimanipulasi. Dosen di-deep-link ke
    // Rekap Nilai (utk koreksi/verifikasi) dari tombol "Koreksi Nilai" di LMS (fe-ucl).
    // Mahasiswa di-deep-link ke halaman input token (bukan student-dashboard) dari tombol
    // "Ikuti Ujian di Sistem CBT" — mereka sudah lihat token di aktivitas LMS, jangan disuruh
    // klik lagi "Masuk Ruang Ujian" di dashboard begitu sampai sini.
    const destination =
      pendingDestination ||
      (targetParam === 'create-exam' && roleKind === 'lecturer'
        ? `${base}create-exam`
        : targetParam === 'rekap-nilai' && roleKind === 'lecturer'
        ? `${base}rekap-nilai${examId ? `?exam_id=${encodeURIComponent(examId)}` : ''}`
        : targetParam === 'take-exam' && roleKind === 'student'
        ? `${base}take-exam`
        : roleKind === 'lecturer' ? `${base}dashboard` :
          roleKind === 'student' ? `${base}student-dashboard` :
          base);

    // Full navigation (bukan react-router navigate) supaya AuthProvider re-init dari
    // localStorage yang baru saja ditulis, sama seperti pola SSO receiver di fe-ucl.
    window.location.href = destination;
  }, []);

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-500 text-sm font-semibold">
      {error ? `SSO gagal: ${error}. Silakan login manual.` : 'Memproses SSO...'}
    </div>
  );
}
