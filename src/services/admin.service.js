import api from './api';

export const adminService = {
  async getPendingUsers() {
    const response = await api.get('/api/admin/users/pending');
    return response.data;
  },

  async getActiveUsers() {
    const response = await api.get('/api/admin/users/active');
    return response.data;
  },

  async approveUser(id, role) {
    const response = await api.put(`/api/admin/users/${id}/approve`, { role });
    return response.data;
  },

  async deleteUser(id) {
    const response = await api.delete(`/api/admin/users/${id}`);
    return response.data;
  },

  // Admin lintas prodi masuk sebagai pengguna lain (sesi admin disimpan untuk kembali).
  async loginAs(id) {
    const response = await api.post(`/api/admin/users/${id}/login-as`);
    const { token, user } = response.data;
    localStorage.setItem('loginas_backup', JSON.stringify({
      token: localStorage.getItem('token'),
      role: localStorage.getItem('role'),
      email: localStorage.getItem('email'),
      nama: localStorage.getItem('nama'),
    }));
    localStorage.setItem('token', token);
    localStorage.setItem('role', user.role);
    localStorage.setItem('email', user.email);
    localStorage.setItem('nama', user.nama || user.email);
    const base = import.meta.env.BASE_URL;
    const role = String(user.role).toLowerCase();
    window.location.replace(
      role.includes('admin') ? `${base}admin` : role.includes('mahasiswa') ? `${base}student-dashboard` : `${base}dashboard`
    );
  },

  exitLoginAs() {
    const raw = localStorage.getItem('loginas_backup');
    if (!raw) return;
    const b = JSON.parse(raw);
    localStorage.removeItem('loginas_backup');
    ['token', 'role', 'email', 'nama'].forEach((k) => b[k] != null && localStorage.setItem(k, b[k]));
    window.location.replace(`${import.meta.env.BASE_URL}admin`);
  },
};

export default adminService;
