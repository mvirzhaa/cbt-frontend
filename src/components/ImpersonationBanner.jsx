import adminService from '../services/admin.service';

export default function ImpersonationBanner() {
  if (!localStorage.getItem('loginas_backup')) return null;
  return (
    <div style={{ position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: 99999 }} className="bg-amber-500 text-white text-sm px-4 py-2 flex items-center justify-between">
      <span>Anda masuk sebagai <b>{localStorage.getItem('nama') || 'pengguna lain'}</b> (mode login as).</span>
      <button type="button" onClick={() => adminService.exitLoginAs()} className="bg-white text-amber-700 font-semibold px-3 py-1 rounded">Kembali ke akun admin</button>
    </div>
  );
}
