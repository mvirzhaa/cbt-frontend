/**
 * Alamat kembali ke UCL LMS (halaman mata kuliah di menu Pembelajaran) yang disimpan
 * SsoCallback dari parameter `returnTo` saat mahasiswa/dosen masuk dari LMS.
 *
 * `returnTo` datang dari query string, jadi divalidasi sebelum dipakai untuk redirect:
 * hanya http(s), dan bila VITE_LMS_URL diset origin-nya wajib sama (cegah open-redirect).
 */
export function getSafeLmsReturnUrl() {
  let stored = null;
  try { stored = sessionStorage.getItem('lms_return_url'); } catch (_) { /* noop */ }
  if (!stored) return null;
  try {
    const url = new URL(stored);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const lms = import.meta.env.VITE_LMS_URL;
    if (lms) {
      let lmsOrigin = null;
      try { lmsOrigin = new URL(lms).origin; } catch (_) { /* VITE_LMS_URL tak valid -> abaikan */ }
      if (lmsOrigin && url.origin !== lmsOrigin) return null;
    }
    return url.toString();
  } catch (_) {
    return null;
  }
}

export function clearLmsReturnUrl() {
  try { sessionStorage.removeItem('lms_return_url'); } catch (_) { /* noop */ }
}
