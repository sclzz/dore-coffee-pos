# 3.1 External Interface Requirements (Progres Implementasi Final 100%)

Bagian ini mendokumentasikan antarmuka eksternal serta bukti implementasi program **DORE Coffee & Pastry (Sistem Point of Sale & Table Self-Order)** pada tahap **Final 100% (v2.2.1)**, yang siap digabungkan ke dalam dokumen *Software Requirements Specification (SRS)* kelompok.

---

## 3.1.1 Hardware Interfaces

Sistem **DORE Coffee & Pastry** merupakan aplikasi berbasis web yang dirancang responsif untuk perangkat desktop maupun seluler sehingga tidak memerlukan perangkat keras khusus yang rumit. Perangkat keras yang berinteraksi dengan sistem meliputi:

1. **Perangkat Kasir / Admin (Laptop, PC, atau Tablet):** dilengkapi perangkat input (*keyboard*, *mouse*, atau layar sentuh) dan monitor untuk mengakses dashboard POS, memantau antrean dapur, mengelola menu/stok/meja/akun, serta melihat laporan penjualan melalui web browser.
2. **Perangkat Pelanggan (Smartphone / Perangkat Mobile):** dilengkapi kamera untuk memindai QR Code yang ditempel di meja serta layar sentuh untuk melakukan pemilihan menu, kustomisasi, pemantauan status pesanan, dan pengiriman ulasan secara mandiri.
3. **Printer Thermal 58mm (Opsional):** digunakan pada sisi kasir untuk mencetak struk pembayaran fisik secara langsung melalui fitur `@media print` browser yang telah disesuaikan ukurannya (`58mm auto`).

---

## 3.1.2 Software Interfaces

Pada tahap **Final 100% (v2.2.1)**, arsitektur perangkat lunak **DORE Coffee & Pastry** dibangun menggunakan komponen berikut:

| Komponen | Teknologi / File | Peran dalam Sistem |
| :--- | :--- | :--- |
| **Backend Server** | Node.js & Express 5 (`server.js`, `api/index.js`) | Menangani REST API lengkap (Menu, Kategori, Meja CRUD, Orders & stok atomik, Laporan, Akun RBAC, Notifikasi, Activity Logs, Feedback, Settings), autentikasi JWT, dan *Server-Sent Events* (SSE). |
| **Frontend Web** | HTML5, Tailwind CSS, Vanilla JS, Chart.js (`public/index.html`, `public/order-status.html`, `public/login.html`, `public/admin.html`) | Menyajikan portal Self-Order pelanggan, halaman pelacakan status pesanan, halaman login staff, serta dashboard POS/Admin interaktif. |
| **Database & Backend Service** | Supabase (PostgreSQL, Auth, Storage, Realtime) | Menyimpan tabel `products`, `categories`, `addons`, `store_settings`, `cafe_tables`, `orders`, `waiter_calls`, `feedback`, `notifications`, `activity_logs`, autentikasi staff berbasis RBAC, serta penyimpanan foto menu & avatar. |
| **Lingkungan Pengembangan & Hosting** | Visual Studio Code & Vercel (`vercel.json`) | Editor kode sumber dan platform *deployment* serverless untuk produksi (`https://dore-coffee-pos.vercel.app/`). |

### Dokumentasi Implementasi Kode Program (Final 100%)

#### A. Implementasi Kode Backend (`server.js`)
Menangani endpoint REST API manajemen meja CRUD dengan RBAC (`POST /api/tables`), pemrosesan pesanan dan pemotongan stok atomik via RPC `deduct_order_stock` (`POST /api/orders`), serta pusat notifikasi dan pencatatan log aktivitas (`GET /api/notifications`).

![Kode server.js Manajemen Meja dan RBAC](./code/server.js/01-server-rbac-tables.png)
![Kode server.js Pemesanan dan Stok Atomik](./code/server.js/02-server-orders-stock.png)
![Kode server.js Notifikasi dan Log Aktivitas](./code/server.js/03-server-notifications-logs.png)

#### B. Implementasi Kode Dashboard Admin & Kasir (`public/admin.html`)
Menangani navigasi tab berbasis RBAC (`switchTab`), CRUD meja & generator QR (`saveTableForm`), serta *Notification Drawer* dengan filter kategori & status (`toggleNotificationDrawer`).

![Kode public/admin.html Navigasi Tab dan RBAC](./code/public_admin.html/01-admin-rbac-tabs.png)
![Kode public/admin.html CRUD Meja](./code/public_admin.html/02-admin-tables-crud.png)
![Kode public/admin.html Notification Drawer](./code/public_admin.html/03-admin-notifications-drawer.png)

#### C. Implementasi Kode Halaman Pelanggan (`public/index.html` & `public/order-status.html`)
Menangani modal kustomisasi minuman (`openCustomizeModal`), pengiriman pesanan (`submitOrder`), serta pelacakan status pesanan secara *real-time* pada `public/order-status.html`.

![Kode public/index.html Kustomisasi Minuman](./code/index.html/01-index-menu-customize.png)
![Kode public/index.html Checkout Pesanan](./code/index.html/02-index-checkout.png)
![Kode public/order-status.html Pelacakan Pesanan](./code/order-status.html/01-order-status-tracking.png)

#### D. Implementasi Kode Halaman Login Staff (`public/login.html`)
Menangani formulir login staff serta verifikasi sesi dan penyimpanan token JWT (`handleLogin`).

![Kode public/login.html Autentikasi Staff](./code/login.html/01-login-auth.png)

---

## 3.1.3 Communications Interfaces

Komunikasi data pada sistem **DORE Coffee & Pastry** berjalan melalui arsitektur *client-server* berbasis web dengan mekanisme berikut:

1. **Protokol HTTP/HTTPS & REST API (JSON):** Web browser pada perangkat pelanggan maupun kasir berkomunikasi dengan server Express.js (baik pada lingkungan lokal `http://localhost:3000` maupun produksi HTTPS di `https://dore-coffee-pos.vercel.app`) menggunakan metode standar HTTP (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`) dengan format pertukaran data **JSON**.
2. **Autentikasi & Keamanan Akses (Bearer JWT, RBAC & RLS):** Setiap permintaan ke endpoint sensitif admin/kasir/owner menyertakan header `Authorization: Bearer <token>`. Server memvalidasi token ke Supabase Auth, menegakkan kontrol akses peran (`requireAdmin`, `requireOwnerOrAdmin`), dan mengikat klien database (`req.db`) pada token pengguna tersebut agar kebijakan *Row Level Security* (RLS) selalu diterapkan.
3. **Sinkronisasi Real-Time (SSE & WebSocket):** Pembaruan pesanan masuk (`new_order`), perubahan status (`order_updated`), pembayaran (`order_paid`), pembaruan stok/menu (`menu_updated`), pembaruan meja (`tables_updated`), panggilan pelayan (`waiter_called`), dan notifikasi disiarkan secara *real-time* melalui jalur *Server-Sent Events* (`/api/events`) serta koneksi WebSocket ke Supabase Realtime.

---

## Ringkasan Pencapaian Final (100% — v2.2.1)

| No. | Modul / Fitur | Status | Keterangan |
| :---: | :--- | :---: | :--- |
| 1 | Self-Order Menu Pelanggan (Pencarian, Kategori Dinamis, 41 Menu) | **Selesai (100%)** | Terintegrasi dengan API `/api/menu`, stok real-time, & cek status meja |
| 2 | Kustomisasi Minuman, Keranjang, & Checkout (QRIS/Cash) | **Selesai (100%)** | Mendukung suhu, gula, add-ons, catatan, & perhitungan PB1 10% |
| 3 | Tab Pesanan, Status Tracking (`/order-status.html`), & Pusat Bantuan | **Selesai (100%)** | Tracking status real-time, panggil pelayan, WiFi, & formulir ulasan |
| 4 | Autentikasi Staff & RBAC (`/login.html`) | **Selesai (100%)** | Verifikasi Supabase Auth & kontrol akses `owner`, `admin`, `cashier` |
| 5 | Dashboard POS & Live Kitchen (`/admin.html`) | **Selesai (100%)** | Antrean live, audio alert, kasir walk-in, bayar Tunai/QRIS, struk 58mm & CSV |
| 6 | Manajemen Meja & QR Code (CRUD Lengkap) | **Selesai (100%)** | Tambah/edit/hapus meja (satuan & massal), filter status, unduh & print QR |
| 7 | Manajemen Menu, Kategori & Stok | **Selesai (100%)** | CRUD produk & kategori, upload gambar, kontrol stok cepat & stok menipis |
| 8 | Pusat Notifikasi (*Notification Center & Drawer*) | **Selesai (100%)** | Filter status & kategori notifikasi, tandai dibaca, & bersihkan riwayat |
| 9 | Laporan, Analisis & Riwayat Penjualan | **Selesai (100%)** | KPI, 4 grafik Chart.js, riwayat hingga 6 bulan, & ekspor CSV |
| 10 | Manajemen Akun, Log Aktivitas, Ulasan & Pengaturan Profil | **Selesai (100%)** | CRUD akun staf, audit trail aktivitas, ulasan pelanggan, & profil/password |
