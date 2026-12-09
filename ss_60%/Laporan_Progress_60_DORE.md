# 3.1 External Interface Requirements (Progres Implementasi 60%)

Bagian ini mendokumentasikan antarmuka eksternal serta bukti implementasi program **DORE Coffee & Pastry (Sistem Point of Sale & Table Self-Order)** pada tahap progres **60%**, yang siap digabungkan ke dalam dokumen *Software Requirements Specification (SRS)* kelompok.

---

## 3.1.1 User Interfaces

Antarmuka pengguna (*User Interface*) pada sistem **DORE Coffee & Pastry** dibagi menjadi dua sisi utama, yaitu **Antarmuka Pelanggan (Self-Order Meja)** yang dapat diakses melalui pemindaian QR Code meja tanpa perlu login, serta **Antarmuka Staff (Login & Dashboard Admin/Kasir POS)** yang dilindungi autentikasi berbasis peran (*Role-Based Access Control*).

### A. Antarmuka Pelanggan (*Self-Order Meja*)

#### 1. Halaman Utama Menu Pelanggan (`/`)
Halaman utama pelanggan menampilkan identitas gerai **DORE Coffee & Pastry**, indikator nomor meja aktif (contoh: `Meja 04`), kolom pencarian menu, banner sambutan, filter kategori horizontal (*Semua, Coffee, Matcha, Non Coffee, Tea, Snack, Food, Additional*), daftar kartu menu (`41 Menu Tersedia`) lengkap dengan foto, kategori, deskripsi singkat, harga, serta navigasi bawah (*Menu, Pesanan, Bantuan*).

![Halaman Menu Utama Pelanggan](./ui/06-User-Menu-Utama.png)

#### 2. Modal Kustomisasi Minuman / Detail Pesanan
Saat pelanggan memilih salah satu item menu, sistem menampilkan modal kustomisasi yang memungkinkan pemilihan **Pilihan Suhu** (*Ice/Hot*), **Tingkat Gula** (*Normal 100%, Less Sugar 50%, No Sugar 0%*), **Tambahan (Add-ons)** seperti *Extra Espresso Shot* dan *Extra Gula Aren Syrup*, kolom **Catatan Pesanan**, pengatur jumlah item, serta kalkulasi subtotal secara otomatis sebelum ditambahkan ke keranjang.

![Modal Kustomisasi Minuman](./ui/07-User-Kustomisasi-Minuman.png)

#### 3. Tab Status & Riwayat Pesanan (`Pesanan`)
Tab ini menampilkan status dan riwayat pesanan yang dilakukan dari meja aktif secara *real-time* (seperti status menunggu, diproses, atau selesai). Apabila belum terdapat pesanan pada sesi meja tersebut, sistem menampilkan tampilan *empty state* yang mengarahkan pelanggan untuk memilih menu.

![Tab Status dan Riwayat Pesanan](./ui/08-User-Pesanan.png)

#### 4. Tab Pusat Bantuan & Layanan Meja (`Bantuan`)
Tab bantuan menyediakan layanan cepat bagi pelanggan di meja, meliputi tombol **Panggil Pelayan**, informasi **WiFi Pengunjung DORE** beserta tombol salin kata sandi, informasi jam operasional & sertifikasi halal, serta formulir **Kritik, Saran & Ulasan** dengan rating bintang.

![Tab Pusat Bantuan dan Layanan Meja](./ui/09-User-Bantuan.png)

---

### B. Antarmuka Staff (Login & Dashboard Kasir/Admin POS)

#### 5. Halaman Login Kasir & Admin (`/login.html`)
Halaman autentikasi staff menampilkan formulir login berbasis **Email Admin / Kasir** dan **Password**. Sistem memverifikasi kredensial melalui Supabase Auth dan memeriksa peran staff (`owner`, `admin`, atau `kasir`) sebelum mengarahkan pengguna ke halaman dashboard kasir.

![Halaman Login Kasir](./ui/01-Login-Kasir.png)

#### 6. Dashboard POS & Live Kitchen (`/admin.html`)
Halaman utama dashboard kasir menggabungkan empat modul operasional secara langsung:
* **Pesanan Meja Masuk (Live Kitchen):** menampilkan antrean pesanan pelanggan dengan filter *Semua, Baru, Proses,* dan *Belum Bayar*, dilengkapi notifikasi suara (*Audio Alert*).
* **Riwayat Penjualan Perhari:** ringkasan pesanan selesai per tanggal (hingga 7 hari terakhir) beserta fitur **Download CSV**.
* **Kasir Langsung (Walk-In):** katalog menu cepat untuk pesanan langsung di kasir (*Take Away* atau *Dine In*).
* **Keranjang Kasir:** perhitungan otomatis *Subtotal*, **Pajak PB1 (10%)**, *Total Tagihan*, serta proses pembayaran Tunai/QRIS dan cetak struk.

![Dashboard POS dan Live Kitchen](./ui/02-Admin-POS-Live-Kitchen.png)

#### 7. Manajemen Meja & QR Code
Halaman ini menghasilkan kartu QR Code secara otomatis untuk 12 meja (`Meja 01` hingga `Meja 12`) yang masing-masing mengarah ke URL self-order meja terkait (`/?table=01` s.d. `12`). Staff dapat melihat **Riwayat** transaksi per meja, mengunduh QR satuan (**Unduh QR**), maupun mencetak seluruh kartu meja sekaligus (**Print Semua Kartu Meja**).

![Manajemen Meja dan QR Code](./ui/03-Admin-Manajemen-Meja-QR.png)

#### 8. Manajemen Menu & Stok
Halaman pengelolaan produk menampilkan ringkasan total produk (`41 Produk`), indikator stok menipis dan habis, fitur pencarian dan penyaringan kategori/status stok, serta tabel seluruh menu lengkap dengan foto, kategori, badge, harga, tombol pengatur stok cepat (`-`/`+`), modal atur stok, dan tombol tambah/edit menu.

![Manajemen Menu dan Stok](./ui/04-Admin-Manajemen-Menu.png)

#### 9. Laporan & Analisis Penjualan
Halaman analitik (khusus peran *Owner* dan *Admin*) menyediakan filter periode (*Hari Ini, 7 Hari Terakhir, 30 Hari Terakhir, Custom*), 4 kartu KPI utama (*Total Pendapatan, Total Transaksi, Total Transaksi QRIS, Total Transaksi Cash*), serta 4 visualisasi grafik berbasis **Chart.js** (*Tren Pendapatan Harian, Penjualan per Kategori Menu, Tren Jumlah Transaksi Harian, Analisis Jam Ramai*) dan peringkat **Menu Paling Laris (Top 5)**.

![Laporan dan Analisis Penjualan](./ui/05-Admin-Laporan-Penjualan.png)

---

## 3.1.2 Hardware Interfaces

Sistem **DORE Coffee & Pastry** merupakan aplikasi berbasis web yang dirancang responsif untuk perangkat desktop maupun seluler sehingga tidak memerlukan perangkat keras khusus yang rumit. Perangkat keras yang berinteraksi dengan sistem meliputi:

1. **Perangkat Kasir / Admin (Laptop, PC, atau Tablet):** dilengkapi perangkat input (*keyboard*, *mouse*, atau layar sentuh) dan monitor untuk mengakses dashboard POS, memantau antrean dapur, mengelola menu/stok, serta melihat laporan penjualan melalui web browser.
2. **Perangkat Pelanggan (Smartphone / Perangkat Mobile):** dilengkapi kamera untuk memindai QR Code yang ditempel di meja serta layar sentuh untuk melakukan pemilihan menu dan pembayaran secara mandiri.
3. **Printer Thermal 58mm (Opsional):** digunakan pada sisi kasir untuk mencetak struk pembayaran fisik secara langsung melalui fitur `@media print` browser yang telah disesuaikan ukurannya (`58mm auto`).

---

## 3.1.3 Software Interfaces

Pada tahap progres implementasi **60%**, arsitektur perangkat lunak **DORE Coffee & Pastry** dibangun menggunakan komponen berikut:

| Komponen | Teknologi / File | Peran dalam Sistem |
| :--- | :--- | :--- |
| **Backend Server** | Node.js & Express.js (`server.js`) | Menangani REST API, autentikasi JWT, validasi stok & pesanan, analitik laporan, serta *Server-Sent Events* (SSE). |
| **Frontend Web** | HTML5, Tailwind CSS, Vanilla JS, Chart.js (`public/index.html`, `public/admin.html`, `public/login.html`) | Menyajikan antarmuka Self-Order pelanggan, halaman login, dan dashboard POS/Admin interaktif. |
| **Database & Backend Service** | Supabase (PostgreSQL, Auth, Storage, Realtime) | Menyimpan tabel `products`, `categories`, `addons`, `store_settings`, `cafe_tables`, `orders`, `waiter_calls`, `feedback`, autentikasi staff berbasis RBAC, serta penyimpanan foto menu (`menu-images`). |
| **Lingkungan Pengembangan & Hosting** | Visual Studio Code & Vercel | Editor kode sumber dan platform *deployment* aplikasi web (`https://dore-coffee-pos.vercel.app/`). |

### Dokumentasi Implementasi Kode Program (60%)

#### A. Implementasi Kode Backend (`server.js`)
Menangani REST API Menu & Produk (`/api/menu`, `/api/admin/menu`, `PUT /api/products/:id`), Orders & Pembayaran termasuk RPC atomik `deduct_order_stock`, Analitik Laporan (`/api/reports/daily` & `/api/reports/analytics`), serta Autentikasi Staff (`/api/auth/login`, `/logout`, `/me`).

![Kode server.js Bagian 1](./code/server.js/Screenshot%202026-12-08%20213142.png)
![Kode server.js Bagian 2](./code/server.js/Screenshot%202026-12-08%20213310.png)
![Kode server.js Bagian 3](./code/server.js/Screenshot%202026-12-08%20213339.png)

#### B. Implementasi Kode Dashboard Admin & Kasir (`public/admin.html`)
Menangani operasional POS & Live Kitchen, generator kartu QR meja (`renderTableCards`), manajemen menu & stok cepat (`renderAdminMenu`, `adjustStockInline`, `saveQuickStock`), serta visualisasi grafik laporan penjualan berbasis `Chart.js`.

![Kode public/admin.html Bagian 1](./code/public_admin.html/Screenshot%202026-12-08%20214508.png)
![Kode public/admin.html Bagian 2](./code/public_admin.html/Screenshot%202026-12-08%20214528.png)
![Kode public/admin.html Bagian 3](./code/public_admin.html/Screenshot%202026-12-08%20214733.png)
![Kode public/admin.html Bagian 4](./code/public_admin.html/Screenshot%202026-12-08%20214751.png)

#### C. Implementasi Kode Halaman Pelanggan (`public/index.html`)
Menangani pemuatan dan penyaringan menu (`loadMenu`, `renderCategories`, `renderProducts`), modal kustomisasi minuman (`openCustomizeModal`, `selectTemp`, `selectSugar`, `calcModalTotal`), serta keranjang dan pengiriman pesanan (QRIS/Cash).

![Kode public/index.html Bagian 1](./code/index.html/Screenshot%202026-12-08%20215230.png)
![Kode public/index.html Bagian 2](./code/index.html/Screenshot%202026-12-08%20215242.png)
![Kode public/index.html Bagian 3](./code/index.html/Screenshot%202026-12-08%20215255.png)
![Kode public/index.html Bagian 4](./code/index.html/Screenshot%202026-12-08%20215313.png)

#### D. Implementasi Kode Halaman Login Kasir (`public/login.html`)
Menangani formulir login staff serta verifikasi sesi dan token autentikasi (`handleLogin`).

![Kode public/login.html](./code/login.html/Screenshot%202026-12-08%20215932.png)

---

## 3.1.4 Communications Interfaces

Komunikasi data pada sistem **DORE Coffee & Pastry** berjalan melalui arsitektur *client-server* berbasis web dengan mekanisme berikut:

1. **Protokol HTTP/HTTPS & REST API (JSON):** Web browser pada perangkat pelanggan maupun kasir berkomunikasi dengan server Express.js (baik pada lingkungan lokal `http://localhost:3000` maupun produksi HTTPS di `https://dore-coffee-pos.vercel.app`) menggunakan metode standar HTTP (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`) dengan format pertukaran data **JSON**.
2. **Autentikasi & Keamanan Akses (Bearer JWT & RLS):** Setiap permintaan ke endpoint sensitif admin/kasir menyertakan header `Authorization: Bearer <token>`. Server memvalidasi token ke Supabase Auth dan mengikat klien database (`req.db`) pada token pengguna tersebut agar kebijakan *Row Level Security* (RLS) selalu ditegakkan.
3. **Sinkronisasi Real-Time (SSE & WebSocket):** Pembaruan pesanan masuk (`new_order`), perubahan status (`order_updated`), pembayaran (`order_paid`), pembaruan stok menu (`menu_updated`), dan panggilan pelayan (`waiter_called`) disiarkan secara *real-time* melalui jalur *Server-Sent Events* (`/api/events`) serta koneksi WebSocket ke Supabase.

> *[Sisipkan Screenshot VS Code + Terminal `node server.js` yang menampilkan server aktif berjalan, serupa contoh halaman 22 dokumen referensi]*

---

## Ringkasan Pencapaian Progres 60%

| No. | Modul / Fitur | Status | Keterangan |
| :---: | :--- | :---: | :--- |
| 1 | Self-Order Menu Pelanggan (Pencarian, Kategori, 41 Menu) | Selesai | Terintegrasi dengan API `/api/menu` & stok real-time |
| 2 | Kustomisasi Minuman, Keranjang, & Checkout (QRIS/Cash) | Selesai | Mendukung suhu, gula, add-ons, catatan, & PB1 10% |
| 3 | Tab Pesanan & Pusat Bantuan Meja | Selesai | Status pesanan meja, panggil pelayan, WiFi, & ulasan |
| 4 | Autentikasi Staff (Login Kasir/Admin) | Selesai | Verifikasi Supabase Auth & RBAC (`owner/admin/kasir`) |
| 5 | Dashboard POS & Live Kitchen | Selesai | Antrean live, kasir walk-in, bayar Tunai/QRIS, struk & CSV |
| 6 | Manajemen Meja & QR Code | Selesai | Generate, unduh, print QR 12 meja & riwayat meja |
| 7 | Manajemen Menu & Stok | Selesai | Tabel 41 produk, kontrol stok cepat, tambah/edit menu |
| 8 | Laporan & Analisis Penjualan | Selesai | KPI & 4 grafik Chart.js berdasarkan filter periode WIB |
| 9 | Modul Lanjutan (Kelola Akun, Riwayat Aktivitas, Pengujian Akhir) | Tahap Berikutnya (40%) | Disiapkan untuk penyempurnaan menuju progres 100% |
