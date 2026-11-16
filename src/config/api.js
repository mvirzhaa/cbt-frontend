export const API_BASE_URL =
  (import.meta.env.VITE_API_BASE_URL || 'https://u-talent.uika-bogor.ac.id/cbt-api').replace(/\/+$/, '');

// Halaman login E-Portal (tujuan redirect saat sesi CBT habis / belum login).
// E-Portal kini dilayani di root domain (/login). Override lewat VITE_EPORTAL_LOGIN_URL
// bila deployment berbeda (mis. https://host/eportal/login).
export const EPORTAL_LOGIN_URL =
  import.meta.env.VITE_EPORTAL_LOGIN_URL || 'https://eportal.uika-bogor.ac.id/login';
