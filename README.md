# DORE Coffee & Pastry — POS & Table Self-Ordering System

Sistem Point of Sale (POS) dan pemesanan mandiri berbasis QR meja (*table self-ordering*) untuk **DORE Coffee & Pastry**.

## Tech Stack

- **Backend:** Node.js, Express 5 (`server.js`), Serverless entry untuk Vercel (`api/index.js`, `vercel.json`)
- **Database, Auth & Realtime:** Supabase (PostgreSQL, Supabase Auth, Realtime)
- **Frontend:** HTML, Tailwind CSS (CDN), Vanilla JavaScript

## Fitur Utama

### Portal Pelanggan (`/` & `/order-status.html`)
- **Menu & Kategori Dinamis:** Daftar kategori dan produk dimuat langsung dari database, lengkap dengan status ketersediaan dan stok.
- **Kustomisasi Minuman:** Pilihan suhu (*Hot/Ice*), tingkat gula, dan *add-on* sesuai jenis minuman.
- **Keranjang & Pajak:** Perhitungan subtotal dan pajak PB1 10% secara otomatis.
- **Tracking Pesanan:** Halaman status pesanan (`/order-status.html`) yang memantau progres pesanan (*Menunggu Pembayaran/Konfirmasi*, *Sedang Diracik*, *Siap Disajikan*, *Selesai*) sesuai riwayat ID pesanan di perangkat.
- **Layanan Meja & Feedback:** Tombol panggil pelayan dan formulir ulasan pelanggan.

### Dashboard Kasir & Manajemen (`/admin.html` & `/login.html`)
- **POS & Live Kitchen:** Antrean pesanan masuk real-time dengan notifikasi suara, input pesanan *walk-in*, kalkulator kembalian tunai, pembayaran QRIS, dan cetak struk thermal 58mm.
- **Manajemen Menu, Kategori & Stok:** Tambah/edit produk, upload gambar menu, atur stok serta batas stok menipis, dan kelola kategori (ikon, gambar, status aktif).
- **Manajemen Meja & QR:** Tambah/edit/hapus meja (satuan atau massal), filter status meja, serta generate QR code siap cetak untuk tiap meja.
- **Role-Based Access Control (RBAC):** Autentikasi menggunakan Supabase Auth dengan peran `owner`, `admin`, dan `cashier`.
- **Laporan, Notifikasi & Audit:** Rekap penjualan harian dan analitik, pusat notifikasi (*notification drawer* dengan filter status & kategori), manajemen akun staf, pengaturan toko, pengaturan profil/password, dan log aktivitas sistem.

## Menjalankan Secara Lokal

### 1. Prasyarat
- Node.js (disarankan v18+)
- Project Supabase yang sudah dikonfigurasi

### 2. Instalasi & Konfigurasi
```bash
npm install
```

Salin `.env.example` menjadi `.env`, lalu sesuaikan nilainya:
```env
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_PUBLISHABLE_KEY=your_publishable_key
SUPABASE_SERVICE_ROLE_KEY=your_service_role_key
PORT=3000
```

*(Opsional)* Jika belum memiliki akun Owner di Supabase Auth, jalankan script provisioning:
```bash
node scripts/create-owner.js
```

### 3. Jalankan Server
```bash
npm start
```
Atau di Windows, dapat langsung menjalankan `run.bat`. Server akan berjalan di port `3000` (lokal dan alamat IP Wi-Fi/LAN yang ditampilkan di terminal).

## Halaman Utama

| Halaman | Path | Keterangan |
|---|---|---|
| Menu Pelanggan | `/?table=04` | Portal pemesanan pelanggan berdasarkan nomor meja pada QR |
| Status Pesanan | `/order-status.html` | Pelacakan status pesanan aktif dan riwayat di perangkat |
| Login Staf | `/login.html` | Halaman masuk untuk Owner, Admin, dan Kasir |
| Dashboard Kasir & Admin | `/admin.html` | POS, Live Kitchen, manajemen meja/menu/kategori, laporan, dan pengaturan |

## Struktur Direktori

```text
.
├── api/                # Entrypoint serverless untuk deployment Vercel
├── data/               # Data referensi awal (db.json)
├── public/             # Halaman frontend (index, order-status, login, admin) & aset gambar
├── scripts/            # Script utilitas (create-owner.js)
├── server.js           # Server Express & REST API utama
├── package.json
└── vercel.json
```
