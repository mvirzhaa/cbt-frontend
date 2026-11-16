import axios from 'axios';
import { API_BASE_URL, EPORTAL_LOGIN_URL } from '../config/api';

const api = axios.create({
  baseURL: API_BASE_URL,
});

// Request interceptor: Automatically inject token
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Response interceptor: Global error handling
// 401 = sesi diakhiri (mis. logout dari E-Portal). 403 dengan pesan token = JWT CBT
// kedaluwarsa/rusak. Keduanya sama-sama berarti "harus masuk lagi", jadi bersihkan sesi
// lokal dan kembali ke E-Portal -- jangan biarkan pengguna terjebak di halaman error.
let redirectingToLogin = false;
const isDeadSession = (error) => {
  const status = error.response?.status;
  if (status === 401) return true;
  if (status === 403) {
    const msg = String(error.response?.data?.message || '').toLowerCase();
    return msg.includes('token tidak valid') || msg.includes('token tidak ditemukan');
  }
  return false;
};

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (isDeadSession(error) && !redirectingToLogin) {
      // Jangan redirect bila sedang di halaman login/SSO untuk mencegah loop.
      const base = (import.meta.env.BASE_URL || '/').replace(/\/+$/, '');
      const currentPath = window.location.pathname.replace(/\/+$/, '');
      if (currentPath !== base && currentPath !== `${base}/sso`) {
        redirectingToLogin = true;
        ['token', 'role', 'nama', 'email'].forEach((k) => localStorage.removeItem(k));
        window.location.replace(EPORTAL_LOGIN_URL);
      }
    }
    return Promise.reject(error);
  }
);

export default api;
