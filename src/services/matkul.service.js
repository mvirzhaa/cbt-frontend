import api from './api';

export const matkulService = {
  async getMatkul() {
    const response = await api.get('/api/matakuliah');
    return response.data;
  },

  // Dropdown form ujian: dosen -> hanya mata kuliah yang ia ajar di SIAKAD; admin -> semua.
  // Respons { data, source: 'siakad'|'local', warning? }.
  async getMyMatkul() {
    const response = await api.get('/api/matakuliah/mine');
    return response.data;
  },

  async createMatkul(payload) {
    const response = await api.post('/api/matakuliah', payload);
    return response.data;
  },

  async ensureMatkul(payload) {
    const response = await api.post('/api/matakuliah/ensure', payload);
    return response.data;
  },

  async importSiakad(items) {
    const response = await api.post('/api/matakuliah/import-siakad', { items });
    return response.data;
  },

  async updateMatkul(kodeMk, payload) {
    const response = await api.put(`/api/matakuliah/${kodeMk}`, payload);
    return response.data;
  },

  async deleteMatkul(kodeMk) {
    const response = await api.delete(`/api/matakuliah/${kodeMk}`);
    return response.data;
  }
};

export default matkulService;
