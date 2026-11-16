import { useState, useEffect, useCallback, useRef } from 'react'; // 🤖 Tambahan useRef untuk Kamera
import { motion, AnimatePresence } from 'framer-motion';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Swal from 'sweetalert2';
import examService from '../services/exam.service';
import proctoringService from '../services/proctoring.service';
import { formatWaktu, extractBlobErrorMessage } from '../utils/format.utils';
import MathText from '../components/MathText';
import { getSafeLmsReturnUrl, clearLmsReturnUrl } from '../utils/lmsReturn';
import { unlockExamAlarm, startExamAlarm, stopExamAlarm } from '../utils/examAlarm';
// 🤖 face-api.js di-load secara dinamis (lazy) untuk mengurangi ukuran bundle

export default function TakeExam() {
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();

    // State Lobi
    const [token, setToken] = useState('');
    const [isExamStarted, setIsExamStarted] = useState(false);
    const [isLoading, setIsLoading] = useState(false);

    const [examData, setExamData] = useState(null);
    const [questions, setQuestions] = useState([]);
    // Backend menolak verify-token dengan seb_required:true kalau ujian ini wajib SEB
    // tapi request tidak datang dari SEB asli (lihat services/sebService.js di cbt-api).
    const [sebBlocked, setSebBlocked] = useState(false);
    const [downloadingSeb, setDownloadingSeb] = useState(false);

    // File .seb yang dosen generate menaruh token di Start URL (?token=...) supaya
    // mahasiswa tidak perlu ngetik ulang -- tinggal izinkan kamera & baca S&K.
    // Cuma PREFILL (bisa ditimpa manual), bukan auto-submit, kalau-kalau token
    // sudah berubah sejak file .seb itu dibuat.
    useEffect(() => {
        const prefillToken = searchParams.get('token');
        if (prefillToken) setToken(prefillToken.toUpperCase());
    }, [searchParams]);

    const handleDownloadSebConfig = async () => {
        if (!token) return Swal.fire('Perhatian', 'Isi token ujian dulu, baru unduh file .seb-nya.', 'warning');
        setDownloadingSeb(true);
        try {
            const blob = await examService.downloadSebConfig(token);
            const url = window.URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = 'ujian.seb';
            document.body.appendChild(link);
            link.click();
            link.remove();
            window.URL.revokeObjectURL(url);
        } catch (error) {
            const message = await extractBlobErrorMessage(error, 'Gagal mengunduh file .seb.');
            Swal.fire('Gagal', message, 'error');
        } finally {
            setDownloadingSeb(false);
        }
    };
    
    // State Syarat & Ketentuan
    const [showTerms, setShowTerms] = useState(false);
    const [isAgreed, setIsAgreed] = useState(false);
    
    // State Eksekusi (Teks & File)
    const [currentIndex, setCurrentIndex] = useState(0);
    const [answers, setAnswers] = useState({}); 
    const [files, setFiles] = useState({});
    const [timeLeft, setTimeLeft] = useState(0);
    const [isSubmitting, setIsSubmitting] = useState(false);
    // Ref (bukan state) agar cek-nya sinkron: auto-submit (timer habis) dan submit manual
    // bisa saja terpicu nyaris bersamaan, dan re-render state tidak cukup cepat untuk mencegah keduanya jalan.
    const isSubmittingRef = useRef(false);

    // =========================================================================
    // 🤖 STATE & REFS KHUSUS AI PROCTORING
    // =========================================================================
    const videoRef = useRef(null);   // Tempat kamera berjalan secara ghoib
    const canvasRef = useRef(null);  // Tempat melukis/menangkap screenshot
    const streamRef = useRef(null);  // Pengendali nyala/mati kamera
    const lastReportTimeByType = useRef({}); // Cooldown PER jenis pelanggaran agar tidak spam screenshot tiap detik
    const faceapiRef = useRef(null); // 🤖 Referensi ke modul face-api.js (lazy loaded)
    const [isAiReady, setIsAiReady] = useState(false);

    // 🤖 1. PERSIAPAN OTAK AI SAAT HALAMAN DIBUKA (LAZY LOAD)
    useEffect(() => {
        const loadAiModels = async () => {
            try {
                // Lazy import face-api.js agar tidak masuk main bundle
                const faceapi = await import('face-api.js');
                faceapiRef.current = faceapi;
                // Memuat model pengenal wajah dari folder /models yang sudah Kapten buat
                await faceapi.nets.tinyFaceDetector.loadFromUri('/cbt/models');
                setIsAiReady(true);
                console.log("🤖 Mesin Pengawas AI Siap Beroperasi!");
            } catch (error) {
                console.error("🚨 Gagal memuat otak AI:", error);
            }
        };
        loadAiModels();

        // 🧹 Cleanup: Otomatis matikan kamera jika mahasiswa keluar dari halaman ini
        return () => {
            if (streamRef.current) {
                streamRef.current.getTracks().forEach(track => track.stop());
            }
        };
    }, []);

    // 🤖 2. FUNGSI MENANGKAP PELAKU KECURANGAN
    // Cooldown 15 detik dicek di sini (bukan di masing-masing pemanggil) supaya tiap jenis deteksi
    // (wajah, ganti tab, keluar fullscreen, copy-paste, devtools) punya jaring pengaman anti-spam-nya
    // sendiri-sendiri. PENTING: cooldown-nya PER JENIS (bukan satu cooldown global) — kalau global,
    // jenis yang sering nge-trigger (mis. TIDAK_ADA_WAJAH tiap beberapa detik) bisa menghabiskan
    // jatah cooldown terus-menerus dan membuat jenis lain (mis. BERPINDAH_TAB) tidak pernah sempat
    // terlaporkan sama sekali walau benar-benar terjadi.
    const tangkapDanLapor = async (jenisPelanggaran) => {
        const now = Date.now();
        const lastForType = lastReportTimeByType.current[jenisPelanggaran] || 0;
        if (now - lastForType < 15000) return; // Belum 15 detik sejak laporan terakhir untuk jenis ini, diamkan
        lastReportTimeByType.current[jenisPelanggaran] = now;

        const video = videoRef.current;
        const canvas = canvasRef.current;
        
        // Pastikan video, canvas, dan data ujian sudah ada, dan video punya frame siap untuk
        // difoto (kalau belum, drawImage akan menghasilkan foto hitam — lebih baik lewati saja).
        if (!video || !canvas || !examData) return;
        if (video.paused || video.readyState < video.HAVE_CURRENT_DATA) return;

        // Setel ukuran kanvas persis dengan ukuran kamera
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        
        // Jepret! Lukis gambar dari video ke atas kanvas
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

        // Ubah lukisan di kanvas menjadi file gambar asli (JPG) dengan kualitas 60%
        canvas.toBlob(async (blob) => {
            if (!blob) return;

            // Siapkan amplop untuk dikirim ke Backend
            // (identitas mahasiswa diambil backend dari token JWT, tidak perlu dikirim manual)
            const formData = new FormData();
            formData.append('exam_id', examData.id);
            formData.append('jenis_pelanggaran', jenisPelanggaran); // "TIDAK_ADA_WAJAH" atau "LEBIH_DARI_SATU_WAJAH"
            formData.append('foto_bukti', blob, `violation-${Date.now()}.jpg`); // Masukkan file gambarnya

            try {
                // Tembakkan diam-diam ke server tanpa loading di layar mahasiswa
                await proctoringService.reportViolation(formData);
                console.log(`📸 Busted! Bukti ${jenisPelanggaran} berhasil dikirim ke markas.`);
            } catch (error) {
                console.error('🚨 Gagal melaporkan pelanggaran ke server:', error);
            }
        }, 'image/jpeg', 0.6); 
    };

    // 🤖 3. MESIN SCANNER WAJAH BERJALAN (Otomatis saat kamera menyala)
    // 🔧 Dulu ini dipasang lewat prop onPlay pada <video>, dengan clearInterval di-return dari situ.
    // Return value dari event handler biasa TIDAK PERNAH dieksekusi oleh React (beda dari useEffect),
    // jadi interval-nya tidak pernah benar-benar dibersihkan — kalau event `onPlay` sempat menyala
    // ulang (browser jeda/lanjutkan video), interval-interval lama menumpuk dan jalan terus-menerus.
    // Pindah ke useEffect supaya cleanup-nya nyata dan hanya ada satu interval aktif dalam satu waktu.
    // 🎯 Threshold default face-api.js (0.5) cukup ketat untuk kualitas webcam/pencahayaan rata-rata —
    // wajah yang jelas ada di foto bisa saja ke-skor di bawah itu dan disaring habis jadi "0 wajah".
    // Diturunkan ke 0.3 supaya wajah dengan sudut agak menunduk (menatap layar, bukan lurus ke kamera)
    // atau pencahayaan kurang ideal tetap terdeteksi.
    const FACE_SCORE_THRESHOLD = 0.3;
    // 🔁 Selain itu, deteksi & foto bukti dijalankan sebagai dua langkah terpisah (deteksi dulu, baru
    // tangkapDanLapor menggambar frame BARU beberapa saat kemudian) — kalau wajah cuma absen sesaat di
    // satu frame deteksi, hasil foto bisa saja sudah menunjukkan wajah lagi. Mensyaratkan 2 kali
    // berturut-turut "0 wajah" sebelum melapor meredam kedipan/mismatch semacam itu, tanpa
    // menghilangkan kemampuan mendeteksi mahasiswa yang benar-benar pergi dari layar.
    const wajahHilangBerturutRef = useRef(0);
    const WAJAH_HILANG_AMBANG = 2;

    useEffect(() => {
        if (!isExamStarted || !isAiReady) return;

        const scanInterval = setInterval(async () => {
            const faceapi = faceapiRef.current;
            const video = videoRef.current;
            if (!video || !faceapi) return;

            // 🎥 Kalau video belum punya frame siap (buffering/berpindah tab/kamera lag),
            // jangan dianggap "tidak ada wajah" — lewati saja tick ini. Tanpa cek ini, frame
            // kosong/hitam bisa disalahartikan sebagai TIDAK_ADA_WAJAH sekaligus menghasilkan
            // foto bukti hitam (drawImage dari video yang belum punya data juga hitam).
            if (video.paused || video.readyState < video.HAVE_CURRENT_DATA) return;

            // Hitung jumlah wajah di depan layar
            const detections = await faceapi.detectAllFaces(
                video,
                new faceapi.TinyFaceDetectorOptions({ scoreThreshold: FACE_SCORE_THRESHOLD })
            );
            // 🔍 Log sementara untuk diagnosis: kalau TIDAK_ADA_WAJAH masih terus muncul padahal wajah
            // jelas ada, buka DevTools Console (F12) saat ujian berjalan dan lihat baris ini — kalau
            // videoWidth/videoHeight 0 berarti stream kamera bermasalah; kalau ada skor tapi di bawah
            // FACE_SCORE_THRESHOLD berarti perlu diturunkan lagi; kalau detections selalu [] tanpa skor
            // sama sekali, model tidak menemukan kandidat wajah sama sekali (bukan soal threshold).
            console.debug('[AI Proctoring] scan tick', {
                videoWidth: video.videoWidth,
                videoHeight: video.videoHeight,
                jumlahWajah: detections.length,
                skor: detections.map(d => d.score),
            });

            // 🕵️ Heuristik devtools terbuka: celah antara ukuran window luar vs area render dalam
            // (tidak sempurna — bisa false-positive di browser/zoom tertentu — tapi cukup sebagai sinyal awal)
            const devtoolsGap = Math.max(window.outerWidth - window.innerWidth, window.outerHeight - window.innerHeight);
            if (devtoolsGap > 160) {
                tangkapDanLapor('DEVTOOLS_TERDETEKSI');
            }

            // 🚨 EKSEKUSI JEBAKAN BATMAN
            if (detections.length === 0) {
                wajahHilangBerturutRef.current += 1;
                if (wajahHilangBerturutRef.current >= WAJAH_HILANG_AMBANG) {
                    // Mahasiswa kabur dari layar / menutupi kamera
                    tangkapDanLapor('TIDAK_ADA_WAJAH');
                }
            } else {
                wajahHilangBerturutRef.current = 0;
                if (detections.length > 1) {
                    // Ada teman nyontek ikut melihat ke layar
                    tangkapDanLapor('LEBIH_DARI_SATU_WAJAH');
                }
            }
        }, 3000);

        return () => clearInterval(scanInterval);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isExamStarted, isAiReady]);

    // 🤖 3b. DETEKSI GANTI TAB / MINIMIZE (tidak butuh face-api, jadi terpisah dari scan loop di atas)
    useEffect(() => {
        if (!isExamStarted) return;
        const handleVisibilityChange = () => {
            if (document.hidden) {
                tangkapDanLapor('BERPINDAH_TAB');
                // 🔔 Buzzer di laptop mahasiswa: berbunyi selama tab tidak aktif, berhenti
                // (minimal 3 dtk) begitu mahasiswa kembali ke tab ujian.
                if (!isSubmittingRef.current) startExamAlarm();
            } else {
                stopExamAlarm();
            }
        };
        // Pindah ke jendela/aplikasi lain tanpa tabnya "hidden" (mis. Alt+Tab, layar terbagi).
        const handleWindowBlur = () => {
            if (!isSubmittingRef.current && !document.hasFocus()) startExamAlarm();
        };
        const handleWindowFocus = () => { if (!document.hidden) stopExamAlarm(); };
        document.addEventListener('visibilitychange', handleVisibilityChange);
        window.addEventListener('blur', handleWindowBlur);
        window.addEventListener('focus', handleWindowFocus);
        return () => {
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            window.removeEventListener('blur', handleWindowBlur);
            window.removeEventListener('focus', handleWindowFocus);
            stopExamAlarm({ minMs: 0 });
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isExamStarted]);

    // 🤖 3c. DETEKSI KELUAR DARI MODE LAYAR PENUH
    // 🔇 Dicatat diam-diam (mengikuti pola deteksi wajah yang sudah ada) — mahasiswa TIDAK diberi
    // tahu bahwa ini tercatat sebagai pelanggaran, supaya tidak bisa menyesuaikan perilaku untuk
    // menghindari deteksi berikutnya. Pemberitahuan hanya muncul di dashboard dosen.
    useEffect(() => {
        if (!isExamStarted) return;
        const handleFullscreenChange = () => {
            if (!document.fullscreenElement) {
                tangkapDanLapor('KELUAR_LAYAR_PENUH');
            }
        };
        document.addEventListener('fullscreenchange', handleFullscreenChange);
        return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isExamStarted]);

    // 💓 3d. HEARTBEAT PENGAWAS AI — ping berkala ke backend selama ujian berlangsung.
    // Kalau ping ini berhenti (mis. mahasiswa mematikan script lewat devtools), backend
    // otomatis mencatat pelanggaran PENGAWAS_AI_TIDAK_AKTIF (lihat proctoringHeartbeatService.js di BE).
    useEffect(() => {
        if (!isExamStarted || !examData) return;
        const heartbeatInterval = setInterval(() => {
            proctoringService.sendHeartbeat(examData.id).catch(() => {});
        }, 10000);
        return () => clearInterval(heartbeatInterval);
    }, [isExamStarted, examData]);

    // 🚨 Handler copy/cut/paste/klik-kanan — dipasang langsung sebagai prop React di kontainer
    // ujian (lihat JSX di bawah), bukan listener document global, supaya tidak mengganggu halaman lain.
    const handleClipboardAttempt = (e) => {
        e.preventDefault();
        tangkapDanLapor('MENYALIN_TEMPEL');
    };

    // =========================================================================
    // 📡 1. MASUK RUANG UJIAN (DIMODIFIKASI UNTUK IZIN KAMERA)
    // =========================================================================
    const handleMasukUjian = async (e) => {
        e.preventDefault();
        if (!token) return Swal.fire('Perhatian', 'Token ujian wajib diisi!', 'warning');
        setSebBlocked(false);

        // 🤖 CEK SYARAT MUTLAK: IZINKAN KAMERA SEBELUM MULAI!
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
            streamRef.current = stream; // Simpan akses kameranya
        } catch (err) {
            // Jika mahasiswa menekan "Block", mereka dilarang ikut ujian!
            return Swal.fire({
                icon: 'error', 
                title: 'Akses Ditolak', 
                text: 'Sistem pengawas AI membutuhkan akses kamera. Harap izinkan kamera di browser Anda untuk memulai ujian.'
            });
        }
        
        setIsLoading(true);
        try {
            const resData = await examService.verifyToken(token);
            const data = resData.data;
            setExamData(data.exam);
            setQuestions(data.questions);
            
            setTimeLeft((data.exam.durasi || 90) * 60);
            
            // Tampilkan Modal Syarat & Ketentuan
            setShowTerms(true);
            
            Swal.fire({
                toast: true, position: 'top-end', icon: 'success',
                title: 'Token Valid! Silakan baca syarat ketentuan.', showConfirmButton: false, timer: 2000
            });
        } catch (error) {
            // 🔒 Token gagal diverifikasi — kamera sudah terlanjur dinyalakan di atas, matikan lagi
            // supaya lampu indikator kamera tidak terus menyala padahal ujian belum/tidak jadi mulai.
            if (streamRef.current) {
                streamRef.current.getTracks().forEach(track => track.stop());
                streamRef.current = null;
            }
            const errData = error.response?.data;
            if (errData?.seb_required) {
                setSebBlocked(true);
                Swal.fire({ icon: 'warning', title: 'Wajib Pakai Safe Exam Browser', text: errData.message });
            } else {
                Swal.fire({ icon: 'error', title: 'Akses Ditolak', text: errData?.message || 'Token tidak valid.' });
            }
        } finally {
            setIsLoading(false);
        }
    };

    // 🤖 4. MENGHUBUNGKAN STREAM KAMERA KE ELEMEN VIDEO SETELAH LAYAR UJIAN MUNCUL
    useEffect(() => {
        if (isExamStarted && videoRef.current && streamRef.current) {
            videoRef.current.srcObject = streamRef.current;
        }
    }, [isExamStarted]);

    // 🚀 Lanjut ujian setelah setuju syarat
    const handleSetujuDanMulai = () => {
        if (!isAgreed) return;
        setShowTerms(false);
        unlockExamAlarm(); // buka izin audio dari gestur pengguna (untuk buzzer ganti tab)
        setIsExamStarted(true);
        // 🖥️ Minta mode layar penuh (best-effort — beberapa browser/iframe bisa menolak, tidak fatal)
        if (document.documentElement.requestFullscreen) {
            document.documentElement.requestFullscreen().catch(() => {});
        }

        // 🖥️ 3e. DETEKSI SAFE EXAM BROWSER (mode detect-only — dicatat, TIDAK memblokir ujian).
        // Safe Exam Browser menyisipkan token "SEB" di User-Agent-nya sendiri. Dicek sekali saja
        // di sini (bukan tiap tick scanner) karena User-Agent tidak berubah selama sesi berjalan.
        if (!/SEB/i.test(navigator.userAgent)) {
            tangkapDanLapor('TIDAK_MENGGUNAKAN_SEB');
        }
    };

    // ⌨️ 3f. DETEKSI KETIKAN TIDAK WAJAR (metadata saja — TIDAK merekam isi ketikan).
    // InputEvent.inputType membedakan ketikan manual ('insertText') dari teks yang masuk lewat
    // paste/drag-drop/autofill ('insertFromPaste', 'insertFromDrop', dst). Paste lewat Ctrl+V
    // sudah tertangkap oleh handleClipboardAttempt (event paste), tapi ini menangkap jalur lain
    // yang tidak memicu event paste biasa (drag teks ke kolom, autofill, dsb).
    const JENIS_INPUT_MENCURIGAKAN = ['insertFromPaste', 'insertFromDrop', 'insertFromYank', 'insertReplacementText'];
    const handleInputMencurigakan = (e) => {
        if (e.target?.tagName !== 'TEXTAREA') return;
        if (JENIS_INPUT_MENCURIGAKAN.includes(e.nativeEvent?.inputType)) {
            tangkapDanLapor('KETIKAN_TIDAK_WAJAR');
        }
    };

    // 🖱️ 3g. DETEKSI MOUSE & KEYBOARD TIDAK AKTIF (indikasi kemungkinan remote control/automation,
    // atau perangkat ditinggal begitu saja). Hanya melacak WAKTU aktivitas terakhir (metadata),
    // bukan koordinat/isi — dicek berbarengan (mouse DAN keyboard sama-sama diam) supaya mahasiswa
    // yang murni mengetik esai panjang tanpa menyentuh mouse tidak salah dilaporkan.
    const lastMouseActivity = useRef(Date.now());
    const lastKeyActivity = useRef(Date.now());
    const MOUSE_INACTIVE_THRESHOLD = 3 * 60 * 1000; // 3 menit

    useEffect(() => {
        if (!isExamStarted) return;
        const catatMouse = () => { lastMouseActivity.current = Date.now(); };
        const catatKeyboard = () => { lastKeyActivity.current = Date.now(); };
        window.addEventListener('mousemove', catatMouse);
        window.addEventListener('keydown', catatKeyboard);

        const inactiveCheckInterval = setInterval(() => {
            const now = Date.now();
            const mouseDiam = now - lastMouseActivity.current > MOUSE_INACTIVE_THRESHOLD;
            const keyboardDiam = now - lastKeyActivity.current > MOUSE_INACTIVE_THRESHOLD;
            if (mouseDiam && keyboardDiam) {
                tangkapDanLapor('MOUSE_TIDAK_AKTIF');
            }
        }, 30000);

        return () => {
            window.removeEventListener('mousemove', catatMouse);
            window.removeEventListener('keydown', catatKeyboard);
            clearInterval(inactiveCheckInterval);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isExamStarted]);


    // =========================================================================
    // ⏱️ 2. TIMER HITUNG MUNDUR & AUTO-SUBMIT
    // =========================================================================

    // =========================================================================
    // 📝 3. MANAJEMEN JAWABAN & SUBMIT (TERMASUK FILE)
    // =========================================================================
    const handlePilihJawaban = (questionId, value) => {
        setAnswers(prev => ({ ...prev, [questionId]: value }));
    };

    const handlePilihFile = (questionId, file) => {
        if (file) {
            if (file.size > 5 * 1024 * 1024) {
                return Swal.fire('File Terlalu Besar', 'Maksimal ukuran file adalah 5MB.', 'warning');
            }
            setFiles(prev => ({ ...prev, [questionId]: file }));
            setAnswers(prev => ({ ...prev, [questionId]: "File terlampir" }));
        }
    };

    // Setelah ujian terkumpul: arahkan mahasiswa kembali ke halaman mata kuliah di menu
    // Pembelajaran UCL (alamat disimpan saat masuk dari LMS). Bila tidak masuk dari LMS
    // (akses langsung), tetap ke dashboard mahasiswa CBT seperti sebelumnya.
    const finishAndLeave = useCallback(async (opts) => {
        const lmsUrl = getSafeLmsReturnUrl();
        await Swal.fire({
            ...opts,
            confirmButtonColor: '#0f4c3a',
            confirmButtonText: lmsUrl ? 'Kembali ke UCL' : 'OK',
            timer: lmsUrl ? 2500 : undefined,
            timerProgressBar: !!lmsUrl,
        });
        if (lmsUrl) {
            clearLmsReturnUrl();
            window.location.href = lmsUrl;
        } else {
            navigate('/student-dashboard');
        }
    }, [navigate]);

    const submitKeBackend = useCallback(async () => {
        // 🔒 Ref sinkron: cegah auto-submit (timer habis) dan submit manual jalan berbarengan
        if (isSubmittingRef.current) return;
        isSubmittingRef.current = true;
        setIsSubmitting(true);

        try {
            const formData = new FormData();

            formData.append('exam_id', examData.id);
            formData.append('answers', JSON.stringify(answers));

            Object.keys(files).forEach(qId => {
                if (files[qId]) {
                    formData.append(`file_${qId}`, files[qId]);
                }
            });

            await examService.submitExam(formData);

            // 🤖 Matikan kamera saat selesai ujian
            if (streamRef.current) {
                streamRef.current.getTracks().forEach(track => track.stop());
            }
            if (document.fullscreenElement) document.exitFullscreen().catch(() => {});

            await finishAndLeave({ icon: 'success', title: 'Evaluasi Selesai!', text: 'Jawaban dan Dokumen Anda berhasil direkam. Anda akan diarahkan kembali ke UCL.' });
        } catch (error) {
            if (error.response?.status === 409) {
                // Backend menolak karena ujian ini sudah pernah tersubmit (mis. auto-submit & submit
                // manual sama-sama sempat terkirim) — ini bukan kegagalan, jawaban pertama sudah aman.
                if (streamRef.current) {
                    streamRef.current.getTracks().forEach(track => track.stop());
                }
                if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
                await finishAndLeave({ icon: 'info', title: 'Sudah Terkumpul', text: 'Ujian ini sudah tercatat masuk sebelumnya.' });
                return;
            }
            isSubmittingRef.current = false;
            setIsSubmitting(false);
            Swal.fire('Gagal Menyimpan', 'Terjadi gangguan jaringan saat mengirim data. Jangan tutup jendela ini, coba lagi!', 'error');
        }
    }, [answers, examData, files, navigate, finishAndLeave]);

    const handleKumpulkanManual = async () => {
        if (isSubmittingRef.current) return;

        const dijawab = Object.keys(answers).filter(k => answers[k] && answers[k].trim() !== '').length;
        const total = questions.length;

        const result = await Swal.fire({
            title: 'Akhiri Ujian?',
            html: `Anda telah menjawab <b><span style="color:#10b981;font-size:20px;">${dijawab}</span></b> dari <b>${total}</b> soal.<br/><br/><span style="font-size:13px;color:#64748b;">Data yang telah dikumpulkan tidak dapat ditarik kembali.</span>`,
            icon: 'warning', showCancelButton: true, confirmButtonColor: '#0f4c3a', cancelButtonColor: '#94a3b8',
            confirmButtonText: 'Ya, Kumpulkan Final', cancelButtonText: 'Periksa Ulang', reverseButtons: true
        });

        if (result.isConfirmed) {
            if (isSubmittingRef.current) return; // timer sempat habis selagi dialog konfirmasi terbuka
            Swal.fire({ title: 'Mengirim Data...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
            await submitKeBackend();
        }
    };

    const handleKumpulkanOtomatis = useCallback(async () => {
        if (isSubmittingRef.current) return;
        Swal.fire({ icon: 'info', title: 'Waktu Habis!', text: 'Sistem sedang mengenkripsi dan menyimpan jawaban Anda...', showConfirmButton: false, allowOutsideClick: false });
        await submitKeBackend();
    }, [submitKeBackend]);

    useEffect(() => {
        if (!isExamStarted || timeLeft <= 0) return;
        const timer = setInterval(() => {
            setTimeLeft((prev) => {
                if (prev <= 1) {
                    clearInterval(timer);
                    handleKumpulkanOtomatis();
                    return 0;
                }
                return prev - 1;
            });
        }, 1000);
        return () => clearInterval(timer);
    }, [handleKumpulkanOtomatis, isExamStarted, timeLeft]);


    // =========================================================================
    // 🎨 RENDER TAMPILAN
    // =========================================================================
    if (!isExamStarted) {
        return (
            // ... (KODE DESAIN LOBI KAPTEN TETAP SAMA PERSIS)
            <div className="min-h-[85vh] flex flex-col justify-center py-12 px-4 sm:px-6 relative overflow-hidden -m-6 bg-slate-50">
                <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[800px] h-[800px] bg-gradient-to-tr from-[#0f4c3a]/5 to-[#d4af37]/10 rounded-full blur-[100px] pointer-events-none animate-pulse-slow"></div>

                <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }} className="max-w-md w-full mx-auto relative z-10">
                    <div className="text-center mb-8">
                        <div className="mx-auto h-24 w-24 bg-gradient-to-br from-[#0f4c3a] to-[#092e23] rounded-3xl shadow-xl shadow-[#0f4c3a]/20 flex items-center justify-center mb-6 border-4 border-white transform rotate-3 hover:rotate-0 transition-transform duration-300">
                            <svg className="w-12 h-12 text-[#d4af37]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" /></svg>
                        </div>
                        <h2 className="text-3xl font-black text-slate-900 tracking-tight">Otorisasi Sesi Ujian</h2>
                        <p className="mt-3 text-slate-500 font-medium text-[13px] px-4 leading-relaxed">Masukkan Token Akses Resmi 6 Digit yang diberikan oleh Dosen Pengawas untuk membuka naskah soal.</p>
                    </div>

                    <div className="bg-white py-10 px-8 shadow-[0_20px_60px_rgba(0,0,0,0.05)] border border-slate-100 rounded-[2rem]">
                        {sebBlocked ? (
                            <div className="space-y-6 text-center">
                                <div className="mx-auto h-16 w-16 bg-amber-50 rounded-2xl flex items-center justify-center text-amber-600">
                                    <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 9v2m0 4h.01M4.93 19h14.14c1.1 0 1.73-1.26 1.1-2.17l-7.07-10.3a1.25 1.25 0 00-2.06 0l-7.07 10.3c-.63.91 0 2.17 1.1 2.17z" /></svg>
                                </div>
                                <h3 className="text-lg font-black text-slate-800">Wajib Pakai Safe Exam Browser</h3>
                                <p className="text-[13px] text-slate-500 font-medium leading-relaxed">
                                    Ujian ini hanya bisa dikerjakan lewat aplikasi <span className="font-bold text-slate-700">Safe Exam Browser (SEB)</span>, bukan browser biasa.
                                    Belum punya SEB? Install dulu dari <span className="font-bold text-slate-700">safeexambrowser.org</span> (sekali saja).
                                    Sudah punya SEB tapi belum punya file konfigurasi ujian ini? Unduh lewat tombol di bawah, lalu buka file-nya — token sudah otomatis terisi di dalamnya.
                                </p>
                                <button
                                    type="button"
                                    onClick={handleDownloadSebConfig}
                                    disabled={downloadingSeb}
                                    className="w-full py-3.5 px-4 rounded-2xl text-[13px] font-black tracking-widest text-[#d4af37] bg-gradient-to-r from-[#0f4c3a] to-[#16654e] hover:from-[#092e23] hover:to-[#0f4c3a] transition-all uppercase disabled:opacity-50"
                                >
                                    {downloadingSeb ? 'Mengunduh...' : 'Unduh File .seb Ujian Ini'}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setSebBlocked(false)}
                                    className="w-full py-3.5 px-4 rounded-2xl text-[13px] font-black tracking-widest text-slate-500 bg-slate-100 hover:bg-slate-200 transition-all uppercase"
                                >
                                    Coba Lagi
                                </button>
                            </div>
                        ) : (
                        <form onSubmit={handleMasukUjian} className="space-y-6">
                            <div>
                                <label className="block text-[11px] font-black text-slate-400 mb-3 text-center uppercase tracking-widest">Token Keamanan CBT</label>
                                <input
                                    type="text" required maxLength="6" value={token} onChange={e => setToken(e.target.value.toUpperCase())}
                                    className="block w-full px-4 py-5 bg-slate-50/50 border-2 border-slate-200 rounded-2xl text-center text-4xl font-black text-[#0f4c3a] tracking-[0.4em] uppercase placeholder-slate-200 focus:bg-white focus:outline-none focus:ring-4 focus:ring-[#0f4c3a]/10 focus:border-[#0f4c3a] transition-all shadow-inner"
                                    placeholder="XXXXXX"
                                />
                            </div>

                            <button type="submit" disabled={isLoading || token.length < 5} className="w-full flex justify-center items-center py-4.5 px-4 border border-transparent rounded-2xl shadow-lg shadow-[#0f4c3a]/20 text-[13px] font-black tracking-widest text-[#d4af37] bg-gradient-to-r from-[#0f4c3a] to-[#16654e] hover:from-[#092e23] hover:to-[#0f4c3a] hover:-translate-y-1 transition-all duration-300 disabled:opacity-50 disabled:hover:translate-y-0 disabled:shadow-none uppercase">
                                {isLoading ? (
                                    <span className="flex items-center gap-2">
                                        <div className="w-4 h-4 border-2 border-[#d4af37]/30 border-t-[#d4af37] rounded-full animate-spin"></div>
                                        Memverifikasi...
                                    </span>
                                ) : 'Buka Segel Naskah ➔'}
                            </button>
                        </form>
                        )}
                    </div>
                </motion.div>

                {/* 🌟 MODAL SYARAT & KETENTUAN */}
                <AnimatePresence>
                    {showTerms && (
                        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" />
                            
                            <motion.div initial={{ opacity: 0, scale: 0.95, y: 20 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95, y: 20 }} className="bg-white rounded-3xl shadow-2xl overflow-hidden max-w-2xl w-full relative z-10 flex flex-col max-h-[90vh]">
                                
                                <div className="p-8 border-b border-slate-100 bg-gradient-to-r from-emerald-50 to-teal-50">
                                    <div className="flex items-center gap-4 mb-2">
                                        <div className="w-12 h-12 bg-white rounded-xl shadow-sm border border-emerald-100 flex items-center justify-center text-emerald-600">
                                            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                                        </div>
                                        <div>
                                            <h3 className="text-xl font-black text-slate-800 tracking-tight">Syarat & Ketentuan Ujian</h3>
                                            <p className="text-[13px] font-medium text-slate-500">Anda wajib menyetujui aturan berikut sebelum naskah dibuka.</p>
                                        </div>
                                    </div>
                                </div>

                                <div className="p-8 overflow-y-auto bg-slate-50/50 flex-1">
                                    {examData?.deskripsi && (
                                        <p className="mb-4 p-4 bg-white rounded-2xl border border-slate-100 shadow-sm text-[14px] font-medium text-slate-700 leading-relaxed whitespace-pre-line">{examData.deskripsi}</p>
                                    )}
                                    <ul className="space-y-4">
                                        {(!examData?.exam_terms || examData.exam_terms.length === 0) ? (
                                            <li className="flex gap-4 p-4 bg-white rounded-2xl border border-slate-100 shadow-sm">
                                                <div className="w-6 h-6 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center flex-shrink-0 mt-0.5">✓</div>
                                                <p className="text-[14px] font-medium text-slate-700 leading-relaxed">Menjaga integritas akademik dan kejujuran selama ujian berlangsung.</p>
                                            </li>
                                        ) : (
                                            examData?.exam_terms?.map((term, i) => (
                                                <li key={i} className="flex gap-4 p-4 bg-white rounded-2xl border border-slate-100 shadow-sm">
                                                    <div className="w-6 h-6 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center flex-shrink-0 mt-0.5 text-[11px] font-bold">{i+1}</div>
                                                    <p className="text-[14px] font-medium text-slate-700 leading-relaxed">{term.isi_syarat}</p>
                                                </li>
                                            ))
                                        )}
                                        <li className="flex gap-4 p-4 bg-red-50 rounded-2xl border border-red-100 shadow-sm">
                                            <div className="w-6 h-6 rounded-full bg-red-100 text-red-600 flex items-center justify-center flex-shrink-0 mt-0.5">!</div>
                                            <p className="text-[14px] font-medium text-red-700 leading-relaxed">Sistem AI Proctoring merekam wajah Anda. Kecurangan akan menyebabkan ujian dibatalkan otomatis.</p>
                                        </li>
                                    </ul>
                                </div>

                                <div className="p-8 bg-white border-t border-slate-100">
                                    <label className="flex items-start gap-4 p-5 rounded-2xl border-2 border-slate-200 cursor-pointer transition-all hover:bg-slate-50 mb-6 group">
                                        <div className={`mt-0.5 w-6 h-6 rounded-md border-2 flex items-center justify-center flex-shrink-0 transition-colors ${isAgreed ? 'border-emerald-500 bg-emerald-500' : 'border-slate-300 group-hover:border-emerald-400 bg-white'}`}>
                                            {isAgreed && <svg className="w-3.5 h-3.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M5 13l4 4L19 7" /></svg>}
                                        </div>
                                        <input type="checkbox" checked={isAgreed} onChange={() => setIsAgreed(!isAgreed)} className="hidden" />
                                        <span className={`text-[14px] font-bold leading-relaxed ${isAgreed ? 'text-emerald-700' : 'text-slate-600'}`}>
                                            Saya telah membaca, memahami, dan menyetujui seluruh panduan serta syarat ujian di atas.
                                        </span>
                                    </label>

                                    <div className="flex gap-4">
                                        <button onClick={() => {
                                            // 🔒 Batal masuk setelah kamera sempat dinyalakan saat verifikasi token — matikan lagi
                                            if (streamRef.current) {
                                                streamRef.current.getTracks().forEach(track => track.stop());
                                                streamRef.current = null;
                                            }
                                            setShowTerms(false); setToken('');
                                        }} className="flex-1 py-4 px-4 rounded-xl text-[13px] font-black uppercase tracking-widest bg-slate-100 text-slate-500 hover:bg-slate-200 transition-colors">
                                            Batal Masuk
                                        </button>
                                        <button onClick={handleSetujuDanMulai} disabled={!isAgreed} className="flex-[2] py-4 px-4 rounded-xl text-[13px] font-black uppercase tracking-widest text-white shadow-lg shadow-emerald-500/30 transition-all disabled:opacity-50 disabled:shadow-none bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-600 hover:to-teal-600 flex justify-center items-center gap-2">
                                            Setuju & Mulai Ujian <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M14 5l7 7m0 0l-7 7m7-7H3" /></svg>
                                        </button>
                                    </div>
                                </div>
                            </motion.div>
                        </div>
                    )}
                </AnimatePresence>
            </div>
        );
    }

    const currentQuestion = questions[currentIndex];

    return (
        <div
            className="flex flex-col h-[calc(100dvh-64px)] -m-4 sm:-m-6 bg-slate-100 relative"
            onCopy={handleClipboardAttempt}
            onCut={handleClipboardAttempt}
            onPaste={handleClipboardAttempt}
            onContextMenu={handleClipboardAttempt}
            onInput={handleInputMencurigakan}
        >

            {/* ========================================================= */}
            {/* 🤖 ALAT INTELEJEN RAHASIA (DISEMBUNYIKAN DARI LAYAR) */}
            {/* ========================================================= */}
            <video
                ref={videoRef}
                autoPlay
                muted
                playsInline
                // opacity-0 dan pointer-events-none membuat videonya 100% transparan dan tidak bisa diklik
                className="absolute top-0 left-0 opacity-0 w-[10px] h-[10px] pointer-events-none z-[-1]"
            />
            {/* Kanvas ini untuk memindahkan video menjadi gambar */}
            <canvas ref={canvasRef} className="hidden" />
            {/* ========================================================= */}

            {/* 🌟 HEADER MELAYANG EKSKLUSIF */}
            <div className="min-h-20 bg-white border-b border-slate-200 flex flex-wrap gap-y-2 justify-between items-center px-4 sm:px-8 py-3 shadow-sm sticky top-0 z-30">
                <div className="flex items-center gap-3 sm:gap-5 min-w-0">
                    <div className="p-3 bg-gradient-to-br from-[#0f4c3a] to-[#16654e] text-white rounded-xl shadow-md hidden sm:block">
                        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" /></svg>
                    </div>
                    <div className="min-w-0">
                        <h2 className="text-[14px] sm:text-[16px] font-black text-slate-800 tracking-tight truncate">{examData?.nama_ujian || 'Ujian CBT Resmi'}</h2>
                        <div className="flex flex-wrap items-center gap-2 mt-1">
                            <span className="bg-blue-50 text-blue-700 px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-widest border border-blue-100">{examData?.kode_mk}</span>
                            <span className="text-[12px] font-semibold text-slate-500 truncate">{examData?.mata_kuliah?.nama_mk || 'Mata Kuliah Akademik'}</span>
                        </div>
                    </div>
                </div>

                <div className="flex flex-col items-end">
                    <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest mb-1">Sisa Waktu</span>
                    <div className={`flex items-center gap-2 px-3 sm:px-5 py-1.5 sm:py-2 rounded-xl border-2 font-black text-lg sm:text-2xl tracking-[0.1em] transition-colors shadow-inner ${timeLeft < 300 ? 'bg-red-50 text-red-600 border-red-200 animate-pulse' : 'bg-slate-50 text-[#0f4c3a] border-slate-200'}`}>
                        <svg className="w-4 h-4 sm:w-5 sm:h-5 opacity-70" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                        {formatWaktu(timeLeft)}
                    </div>
                </div>
            </div>

            <div className="flex-1 flex flex-col lg:flex-row overflow-hidden">
                
                {/* 🌟 AREA NASKAH SOAL (KIRI - 75%) */}
                <div className="flex-[3] overflow-y-auto p-6 lg:p-10 relative">
                    <AnimatePresence mode="wait">
                        <motion.div key={currentIndex} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.2 }} className="bg-white rounded-[2rem] shadow-[0_10px_40px_rgba(0,0,0,0.03)] border border-slate-200 min-h-full flex flex-col overflow-hidden">
                            
                            <div className="bg-slate-50 border-b border-slate-100 px-4 sm:px-6 md:px-10 py-4 sm:py-6 flex flex-wrap gap-y-2 justify-between items-center">
                                <div className="flex items-center gap-3 sm:gap-4">
                                    <div className="w-10 h-10 sm:w-12 sm:h-12 bg-white border-2 border-slate-200 rounded-2xl flex items-center justify-center font-black text-lg sm:text-xl text-slate-800 shadow-sm">
                                        {currentIndex + 1}
                                    </div>
                                    <h3 className="text-[12px] sm:text-[13px] font-black text-slate-400 uppercase tracking-widest">Dari {questions.length} Pertanyaan</h3>
                                </div>
                                <span className="bg-amber-50 text-amber-600 px-3 sm:px-4 py-1.5 sm:py-2 rounded-xl text-[11px] font-black uppercase tracking-widest border border-amber-200 flex items-center gap-2">
                                    <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20"><path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z"/></svg>
                                    Bobot: {currentQuestion.bobot_nilai || '10'}
                                </span>
                            </div>

                            <div className="px-4 sm:px-6 md:px-10 py-6 sm:py-8">
                                <div className="text-[17px] text-slate-800 font-medium leading-loose mb-10 whitespace-pre-wrap">
                                    <MathText text={currentQuestion.isi_soal} />
                                </div>

                                <div className="bg-white">
                                    {/* 🔘 PILIHAN GANDA */}
                                    {currentQuestion.tipe_soal === 'TIPE_1' && (
                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                            {currentQuestion.question_options?.map((opt) => {
                                                const isSelected = answers[currentQuestion.id] === opt.label_pilihan;
                                                return (
                                                    <label key={opt.id} className={`flex items-start gap-5 p-5 rounded-2xl border-2 cursor-pointer transition-all duration-200 group ${isSelected ? 'bg-blue-50/50 border-blue-500 shadow-[0_0_20px_rgba(59,130,246,0.1)] ring-1 ring-blue-500' : 'bg-white border-slate-200 hover:border-blue-300 hover:bg-slate-50'}`}>
                                                        <div className={`mt-0.5 w-6 h-6 rounded-full border-2 flex items-center justify-center flex-shrink-0 transition-colors ${isSelected ? 'border-blue-600 bg-blue-600' : 'border-slate-300 group-hover:border-blue-400 bg-white'}`}>
                                                            {isSelected && <div className="w-2 h-2 bg-white rounded-full"></div>}
                                                        </div>
                                                        <input type="radio" name={`soal-${currentQuestion.id}`} value={opt.label_pilihan} checked={isSelected} onChange={() => handlePilihJawaban(currentQuestion.id, opt.label_pilihan)} className="hidden" />
                                                        <div className="flex gap-2">
                                                            <span className={`font-black text-[16px] ${isSelected ? 'text-blue-700' : 'text-slate-500'}`}>{opt.label_pilihan}.</span>
                                                            <span className={`text-[15px] leading-relaxed ${isSelected ? 'text-blue-900 font-semibold' : 'text-slate-700 font-medium'}`}><MathText text={opt.teks_pilihan} /></span>
                                                        </div>
                                                    </label>
                                                )
                                            })}
                                        </div>
                                    )}

                                    {/* ☑️ PILIHAN GANDA MULTIPLE CHOICE (bisa pilih > 1) */}
                                    {currentQuestion.tipe_soal === 'TIPE_2' && (
                                        <div>
                                            <p className="text-[11px] text-purple-600 font-bold mb-4 bg-purple-50 px-4 py-2.5 rounded-xl border border-purple-100 flex items-center gap-2">
                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                                                Anda dapat memilih <strong>lebih dari satu</strong> jawaban yang benar.
                                            </p>
                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                                {currentQuestion.question_options?.map((opt) => {
                                                    // Parse current selections from comma-separated string
                                                    const currentSelections = (answers[currentQuestion.id] || '').split(',').filter(s => s.trim());
                                                    const isSelected = currentSelections.includes(opt.label_pilihan);
                                                    return (
                                                        <label key={opt.id} className={`flex items-start gap-5 p-5 rounded-2xl border-2 cursor-pointer transition-all duration-200 group ${isSelected ? 'bg-purple-50/50 border-purple-500 shadow-[0_0_20px_rgba(147,51,234,0.1)] ring-1 ring-purple-500' : 'bg-white border-slate-200 hover:border-purple-300 hover:bg-slate-50'}`}>
                                                            <div className={`mt-0.5 w-6 h-6 rounded-md border-2 flex items-center justify-center flex-shrink-0 transition-colors ${isSelected ? 'border-purple-600 bg-purple-600' : 'border-slate-300 group-hover:border-purple-400 bg-white'}`}>
                                                                {isSelected && <svg className="w-3.5 h-3.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M5 13l4 4L19 7" /></svg>}
                                                            </div>
                                                            <input type="checkbox" checked={isSelected} onChange={() => {
                                                                const selections = (answers[currentQuestion.id] || '').split(',').filter(s => s.trim());
                                                                let newSelections;
                                                                if (selections.includes(opt.label_pilihan)) {
                                                                    newSelections = selections.filter(s => s !== opt.label_pilihan);
                                                                } else {
                                                                    newSelections = [...selections, opt.label_pilihan].sort();
                                                                }
                                                                handlePilihJawaban(currentQuestion.id, newSelections.join(','));
                                                            }} className="hidden" />
                                                            <div className="flex gap-2">
                                                                <span className={`font-black text-[16px] ${isSelected ? 'text-purple-700' : 'text-slate-500'}`}>{opt.label_pilihan}.</span>
                                                                <span className={`text-[15px] leading-relaxed ${isSelected ? 'text-purple-900 font-semibold' : 'text-slate-700 font-medium'}`}><MathText text={opt.teks_pilihan} /></span>
                                                            </div>
                                                        </label>
                                                    );
                                                })}
                                            </div>
                                            {(answers[currentQuestion.id] || '').split(',').filter(s => s.trim()).length > 0 && (
                                                <div className="mt-4 p-3 bg-purple-50 border border-purple-200 rounded-xl">
                                                    <p className="text-[11px] font-black text-purple-700 uppercase tracking-widest">
                                                        Jawaban terpilih: {(answers[currentQuestion.id] || '').split(',').filter(s => s.trim()).join(', ')}
                                                    </p>
                                                </div>
                                            )}
                                        </div>
                                    )}

                                    {/* 📝 ESAI PANJANG (AI) */}
                                    {currentQuestion.tipe_soal === 'TIPE_3' && (
                                        <div className="h-full flex flex-col">
                                            <div className="flex items-center justify-between mb-4">
                                                <label className="text-[12px] font-black text-slate-500 uppercase tracking-widest flex items-center gap-2">
                                                    <svg className="w-5 h-5 text-emerald-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
                                                    Lembar Uraian Esai
                                                </label>
                                                <span className="text-[10px] font-bold text-slate-400 bg-slate-100 px-3 py-1 rounded-full">Sistem Penilaian AI Aktif</span>
                                            </div>
                                            <textarea value={answers[currentQuestion.id] || ''} onChange={(e) => handlePilihJawaban(currentQuestion.id, e.target.value)} className="w-full min-h-[250px] px-6 py-5 bg-slate-50 rounded-2xl border-2 border-slate-200 focus:bg-white focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10 outline-none text-[16px] font-medium text-slate-800 transition-all resize-none leading-loose shadow-inner" placeholder="Tuliskan uraian argumen Anda dengan bahasa yang jelas dan terstruktur..."></textarea>
                                        </div>
                                    )}

                                    {/* 📁 DESAIN UPLOAD FILE PREMIUM & FUNGSIONAL */}
                                    {currentQuestion.tipe_soal === 'TIPE_4' && (
                                        <div className={`p-10 border-2 border-dashed rounded-[2rem] text-center transition-all duration-300 ${files[currentQuestion.id] ? 'bg-emerald-50/50 border-emerald-400 shadow-sm' : 'bg-blue-50/30 border-blue-200 hover:bg-blue-50/60'}`}>
                                            
                                            {files[currentQuestion.id] ? (
                                                <div className="space-y-5 flex flex-col items-center">
                                                    <div className="w-20 h-20 bg-gradient-to-br from-emerald-400 to-emerald-500 text-white rounded-full flex items-center justify-center shadow-lg shadow-emerald-500/30">
                                                        <svg className="w-10 h-10" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M5 13l4 4L19 7" /></svg>
                                                    </div>
                                                    <div>
                                                        <h4 className="text-[18px] font-black text-slate-800">File Berhasil Dilampirkan</h4>
                                                        <p className="text-[13px] font-medium text-slate-500 mt-1">Dokumen Anda siap dikirim.</p>
                                                    </div>
                                                    <div className="bg-white px-6 py-3 rounded-xl border border-emerald-100 shadow-sm flex items-center gap-3">
                                                        <svg className="w-5 h-5 text-emerald-500" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M4 4a2 2 0 012-2h4.586A2 2 0 0112 2.586L15.414 6A2 2 0 0116 7.414V16a2 2 0 01-2 2H6a2 2 0 01-2-2V4zm2 6a1 1 0 011-1h6a1 1 0 110 2H7a1 1 0 01-1-1zm1 3a1 1 0 100 2h6a1 1 0 100-2H7z" clipRule="evenodd" /></svg>
                                                        <span className="text-[14px] font-bold text-slate-700">{files[currentQuestion.id].name}</span>
                                                    </div>
                                                    <label className="mt-2 inline-flex items-center justify-center px-6 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl text-[12px] font-black uppercase tracking-widest cursor-pointer transition-colors">
                                                        Ganti Dokumen
                                                        <input type="file" className="hidden" onChange={(e) => handlePilihFile(currentQuestion.id, e.target.files[0])} />
                                                    </label>
                                                </div>
                                            ) : (
                                                <div className="space-y-5 flex flex-col items-center">
                                                    <div className="w-20 h-20 bg-white shadow-md rounded-full flex items-center justify-center border border-blue-50 text-blue-500">
                                                        <svg className="w-10 h-10" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" /></svg>
                                                    </div>
                                                    <div>
                                                        <h4 className="text-[18px] font-black text-slate-800">Unggah Lembar Jawaban</h4>
                                                        <p className="text-[13px] font-medium text-slate-500 mt-1 max-w-sm mx-auto">Upload file PDF, JPG, PNG, atau ZIP. Ukuran maksimal yang diizinkan adalah 5MB.</p>
                                                    </div>
                                                    <label className="inline-flex items-center justify-center px-8 py-3.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-[13px] font-black uppercase tracking-widest cursor-pointer shadow-lg shadow-blue-500/30 transition-all active:scale-95">
                                                        Pilih File Dari Perangkat
                                                        <input type="file" className="hidden" onChange={(e) => handlePilihFile(currentQuestion.id, e.target.files[0])} />
                                                    </label>
                                                </div>
                                            )}
                                        </div>
                                    )}

                                </div>
                            </div>

                            <div className="mt-auto px-4 sm:px-6 md:px-10 py-4 sm:py-6 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-3 rounded-b-[2rem]">
                                <button onClick={() => setCurrentIndex(prev => Math.max(0, prev - 1))} disabled={currentIndex === 0} className={`w-full sm:w-auto px-8 py-4 rounded-xl text-[12px] font-black uppercase tracking-widest flex items-center justify-center gap-3 transition-all order-2 sm:order-1 ${currentIndex === 0 ? 'bg-slate-200 text-slate-400 cursor-not-allowed shadow-none' : 'bg-white border-2 border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-100 active:scale-95 shadow-sm'}`}>
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M15 19l-7-7 7-7" /></svg>
                                    Soal Sebelumnya
                                </button>

                                {currentIndex === questions.length - 1 ? (
                                    <button onClick={handleKumpulkanManual} disabled={isSubmitting} className={`w-full sm:w-auto order-1 sm:order-2 px-10 py-4 rounded-xl text-[13px] font-black uppercase tracking-widest shadow-[0_10px_20px_rgba(16,185,129,0.3)] active:scale-95 flex items-center justify-center gap-3 transition-all ${isSubmitting ? 'bg-slate-300 text-slate-500 cursor-not-allowed shadow-none' : 'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white'}`}>
                                        {isSubmitting ? (
                                            <div className="w-4 h-4 border-2 border-slate-400/40 border-t-slate-500 rounded-full animate-spin"></div>
                                        ) : (
                                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M5 13l4 4L19 7" /></svg>
                                        )}
                                        {isSubmitting ? 'Mengirim...' : 'Akhiri & Kumpulkan'}
                                    </button>
                                ) : (
                                    <button onClick={() => setCurrentIndex(prev => Math.min(questions.length - 1, prev + 1))} className="w-full sm:w-auto order-1 sm:order-2 px-10 py-4 bg-[#0f4c3a] hover:bg-[#092e23] text-[#d4af37] rounded-xl text-[13px] font-black uppercase tracking-widest flex items-center justify-center gap-3 active:scale-95 transition-all shadow-[0_10px_20px_rgba(15,76,58,0.2)]">
                                        Soal Selanjutnya
                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M9 5l7 7-7 7" /></svg>
                                    </button>
                                )}
                            </div>

                        </motion.div>
                    </AnimatePresence>
                </div>

                {/* 🌟 NAVIGASI NOMOR SOAL (KANAN - 25%) */}
                <div className="w-full lg:w-[320px] bg-white border-l border-slate-200 flex flex-col shadow-[-20px_0_40px_rgba(0,0,0,0.02)] z-10">
                    <div className="p-4 sm:p-6 border-b border-slate-100 bg-slate-50/50">
                        <h3 className="text-[12px] font-black text-slate-500 uppercase tracking-widest flex items-center gap-2">
                            <svg className="w-5 h-5 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z" /></svg>
                            Peta Navigasi Soal
                        </h3>
                    </div>
                    
                    <div className="flex-1 overflow-y-auto p-4 sm:p-6">
                        <div className="grid grid-cols-6 sm:grid-cols-5 gap-2 sm:gap-3">
                            {questions?.map((q, idx) => {
                                const isAnswered = answers[q.id] && answers[q.id].trim() !== '';
                                const isActive = currentIndex === idx;
                                
                                let boxClass = 'bg-white border-slate-200 text-slate-500 hover:border-blue-400 hover:bg-blue-50 shadow-sm'; 
                                if (isAnswered) boxClass = 'bg-gradient-to-br from-emerald-400 to-emerald-500 border-emerald-500 text-white font-black shadow-md shadow-emerald-500/30'; 
                                if (isActive) boxClass += ' ring-4 ring-blue-500/30 border-blue-500 bg-white text-blue-700 transform scale-110'; 

                                return (
                                    <button key={q.id} onClick={() => setCurrentIndex(idx)} className={`w-full aspect-square rounded-xl border-2 text-[15px] font-black flex items-center justify-center transition-all duration-300 ${boxClass}`}>
                                        {idx + 1}
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    <div className="p-6 bg-slate-800 text-white space-y-4">
                        <h4 className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2">Keterangan Indikator</h4>
                        <div className="flex items-center gap-3">
                            <div className="w-5 h-5 bg-gradient-to-br from-emerald-400 to-emerald-500 rounded border border-emerald-400 shadow-sm"></div>
                            <span className="text-[12px] font-bold tracking-wide">Sudah Dijawab</span>
                        </div>
                        <div className="flex items-center gap-3">
                            <div className="w-5 h-5 bg-white rounded border-2 border-slate-400"></div>
                            <span className="text-[12px] font-bold tracking-wide text-slate-300">Belum Dijawab</span>
                        </div>
                        <div className="flex items-center gap-3">
                            <div className="w-5 h-5 bg-white rounded border-2 border-blue-500 ring-4 ring-blue-500/30 relative">
                                <div className="absolute inset-0 flex items-center justify-center text-blue-600 text-[10px] font-black">#</div>
                            </div>
                            <span className="text-[12px] font-bold tracking-wide text-blue-300">Posisi Saat Ini</span>
                        </div>
                    </div>
                </div>

            </div>
        </div>
    );
}