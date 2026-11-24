# Rencana implementasi transaksi dua arah Shaf Store

Status: **APPROVED / IMPLEMENTATION**. Perubahan kode, tests, file migrasi dan dokumentasi dalam lingkup ini telah disetujui dan sedang diintegrasikan. Verifikasi terpadu belum dilaporkan; tidak ada klaim email/inbox nyata. Deployment produksi, migrasi database toko, pembuatan/pembelian layanan provider dan pengiriman email nyata **belum diotorisasi**.

## 1. Keputusan yang disetujui

1. Checkout tanpa pendaftaran akun dan tanpa password. Pembeli memasukkan email dan memverifikasinya dengan kode sekali pakai sebelum membuat pesanan. Nomor telepon tetap diperlukan untuk operasional, tetapi tidak dianggap identitas terverifikasi.
2. Email terverifikasi memberikan sesi pembeli, terpisah dari login OWNER. Ada menu Pesanan saya, akses lintas perangkat, dan pemulihan akses melalui email yang sama. Ini secara teknis autentikasi passwordless, bukan checkout anonim sepenuhnya.
3. Tautan pesanan privat tersedia sebagai akses baca terbatas untuk satu pesanan. Tautan bukan satu-satunya akses, tidak memberi hak menyetujui deal, membatalkan, atau mengonfirmasi penerimaan. Tindakan tersebut memerlukan sesi email terverifikasi pemilik pesanan.
4. Pesanan, snapshot harga, dan reservasi stok dibuat di server sebelum QRIS ditampilkan. Toko menawarkan rincian pemenuhan; pembeli menyetujuinya; pembayaran mengikuti kesepakatan itu.
5. Harga produk pas; tidak ada tawar-menawar. Untuk pengiriman, toko memesan kurir secara manual dan menagih ongkir yang disepakati bersama harga produk. Total produk, ongkir, dan total tagihan tampil terpisah. Aturan ongkir terpisah tidak berlaku untuk order baru; ketentuan historis dipertahankan saat rekonsiliasi. Kurir tidak dipesan otomatis.
6. Pengiriman menggunakan QRIS; pickup menggunakan Cash atau QRIS. Verifikasi pembayaran tetap manual berdasarkan dana yang benar-benar masuk, bukan screenshot saja.
7. Penerimaan pembeli berbeda dari laporan kurir telah mengantar. Penyelesaian terjadi ketika pembayaran dan serah terima terpenuhi serta tidak ada masalah terbuka.
8. Penolakan bukti tidak membatalkan pesanan. Pembatalan, pengembalian barang, pengembalian stok, dan refund adalah kejadian berbeda.
9. Telegram dan chat web mengarahkan transaksi baru ke checkout yang sama. Pembuatan order langsung melalui kontrak lama chat/Telegram dihapus; riwayat percakapan dan transaksi lama dipertahankan. Asisten AI tidak diberi wewenang menyatakan dana masuk atau barang diterima.

Persetujuan menerima email terverifikasi, autentikasi passwordless, ongkir ditagih toko, dan satu checkout seluruh kanal. Dokumen ini menjadi kontrak implementasi, bukan laporan hasil verifikasi/deployment.

## 2. Prasyarat nyata dan batas lingkup

### Prasyarat email

Baseline sebelum cutover belum memiliki OTP/email transaksi/pemulihan pembeli. Implementasi menambahkan buyer/access, sesi server-side, mail Resend dan tautan baca privat; login OWNER tetap terpisah. Adanya kode integrasi bukan bukti provider/domain/inbox produksi siap.

Provider yang dipilih: Resend melalui HTTP API, tanpa framework autentikasi tambahan. Diperlukan API key server-only, domain pengirim terverifikasi, alamat pengirim, dan URL HTTPS aplikasi. Domain bawaan resend.dev tidak dapat digunakan untuk mengirim ke sembarang pembeli.

Konfigurasi aktual `.env.example`: **NUXT_BUYER_ACCESS_SECRET** acak terpisah dari JWT OWNER ≥32 karakter untuk HMAC OTP; **NUXT_RESEND_API_KEY** server-only; **NUXT_ORDER_EMAIL_FROM** alamat domain pengirim terverifikasi; **NUXT_PUBLIC_SITE_URL** origin aplikasi, wajib HTTPS produksi dan sama dengan Origin mutasi. **NUXT_ORDER_EMAIL_API_BASE** wajib kosong produksi; hanya APP_ENV development/test eksplisit dengan NODE_ENV nonproduction boleh memakai sink `http://127.0.0.1:<port>` yang menerima POST /emails. **NUXT_BUYER_TRUST_PROXY** default false; true hanya di belakang proxy tepercaya yang menimpa X-Forwarded-For dan tidak dapat dilewati klien, bukan forwarded header publik yang bisa dipalsukan. Secret tidak ditulis ke browser/git. Tidak membeli domain/mengaktifkan layanan berbayar tanpa izin terpisah.

Dokumentasi primer: https://resend.com/docs/api-reference/emails/send-email ; https://resend.com/docs/knowledge-base/403-error-resend-dev-domain .

Integrasi/pengujian lokal memakai sink email loopback terisolasi tanpa mengirim email nyata; tidak ada fake-send atau bypass OTP. Inbox nyata memerlukan provider/domain siap dan izin kirim terpisah. Prasyarat eksternal belum tersedia tidak menghentikan pekerjaan lokal, tetapi kelayakan produksi/inbox tidak diklaim. Checkout tidak melewati verifikasi ketika email gagal.

### Termasuk

Alur web end-to-end, akses/pemulihan pembeli, kesepakatan pengiriman, pembayaran manual dan unggah ulang bukti, pickup, pengiriman, penerimaan, pelaporan masalah, pembatalan, pencatatan retur seluruh pesanan dan refund penuh manual, penyatuan transaksi kanal, migrasi data, pembaruan panel admin/analitik/dokumentasi, serta verifikasi.

### Tidak termasuk

Pendaftaran akun berpassword, Google login, SMS/WhatsApp OTP, payment gateway/verifikasi bank otomatis, integrasi API kurir atau peta/radius, negosiasi harga produk, keranjang baru, refund sebagian/retur sebagian, dan live chat manusia. Kasus parsial dicatat sebagai masalah terbuka, bukan dipaksakan menjadi retur/refund seluruh pesanan. Katalog dan konsultasi AI yang ada dipertahankan.

Tidak deploy atau menjalankan migrasi pada database toko tanpa persetujuan yang secara eksplisit mencakup deployment/migrasi live.

## 3. Kontrak status

Status bisnis dipisahkan; UI menampilkan tahap utama berbahasa Indonesia berdasarkan kombinasi tersebut. Frontend tidak menjadi penentu kewenangan; server mengembalikan tindakan yang tersedia untuk aktor saat ini dan memvalidasi ulang setiap mutasi.

### Pesanan: orders.status

- REQUESTED: pesanan tercatat dan stok sementara direservasi; toko belum memberi penawaran pemenuhan.
- OFFERED: toko telah mengirim rincian final, menunggu persetujuan pembeli.
- ACCEPTED: pembeli telah menyetujui versi penawaran yang berlaku; inilah DEAL.
- REVIEW: khusus transaksi aktif hasil migrasi yang membutuhkan peninjauan kelengkapan. Bukan jalan pintas untuk pesanan baru.
- COMPLETED: lunas, serah terima tercatat, tidak ada masalah terbuka.
- CANCELLED: batal sebelum penyerahan barang. Alasan dan siapa yang memutuskan tercatat; refund belum tentu selesai.
- RETURNED: barang yang sudah diserahkan dikembalikan dan retur seluruh pesanan dituntaskan. Tidak berarti barang otomatis layak masuk stok jual.

### Pembayaran

- payment_status: UNPAID / PAID. PAID merupakan fakta dana telah diterima dan paid_at tidak dihapus ketika batal atau refund.
- payment_review: null / PENDING / REJECTED / VERIFIED. REJECTED berarti bukti perlu koreksi atau transaksi belum dapat dicocokkan, bukan bukti pasti tidak ada pembayaran.
- refund_status: NONE / REQUIRED / COMPLETED; **RECONCILE** khusus ketidakpastian refund historis hasil migrasi. Refund mempunyai nominal, alasan, metode/referensi, waktu dan aktor sendiri; tidak menghapus PAID/paid_at.

### Pemenuhan: fulfillment_status

- NOT_READY: belum siap dipenuhi.
- PREPARING: sedang disiapkan.
- READY: siap diambil atau diserahkan ke kurir.
- SHIPPING: seluruh barang diserahkan ke kurir; nama layanan dan referensi pemesanan diperlukan.
- DELIVERED: ada laporan pengantaran dari kurir, belum otomatis diterima pembeli.
- RECEIVED: pembeli mengonfirmasi penerimaan atau admin mencatat konfirmasi nyata di luar aplikasi dengan sumber dan alasan.
- PICKED_UP: serah terima pickup dicatat kasir.

Migrasi **0010_buyer_commerce.sql** memindahkan delivery_status ke fulfillment_status lalu menghapus kolom lama. shipped_at/delivered_at dan fakta uang dipertahankan; waktu persiapan/siap/penerimaan/pickup dan sumber konfirmasi ditambahkan. MIGRATED/HISTORICAL_ADMIN menandai rekonstruksi data lama, bukan konfirmasi langsung pembeli. Tidak ada caller/alias delivery lama dalam kontrak baru.

## 4. Alur checkout, penawaran, dan deal

### Pembeli

1. Memilih produk/jumlah; mengisi nama, nomor telepon, email, metode penerimaan, dan alamat jika diantar.
2. Memverifikasi email dengan OTP; tidak membuat password/profil akun.
3. Menekan Buat pesanan. Server memeriksa harga yang baru dilihat, ketersediaan, dan metode; transaksi membuat snapshot item/harga serta reservasi stok. Jika harga berubah, pesanan tidak dibuat, harga terbaru ditampilkan untuk persetujuan ulang; belum ada pembayaran.
4. Dibawa ke /pesanan/:id. Pesanan tidak bergantung pada variabel receipt di memori; reload membaca data dari server.
5. Menunggu penawaran toko; belum ada instruksi membayar.

### Pengelola

1. Memeriksa kesiapan barang dan alamat. Alamat dalam kota dinilai manual; tidak ada klaim validasi radius otomatis.
2. Mengirim penawaran final: total produk terkunci, ongkir pasti untuk DELIVERY, kurir yang direncanakan, estimasi/window pemenuhan, batas pengambilan jika PICKUP, dan catatan relevan. Untuk PICKUP ongkir wajib nol.
3. Bila tidak dapat dipenuhi, menolak dengan alasan; stok dilepas satu kali.

### Kesepakatan

- Pembeli melihat seluruh rincian dan menyetujui versi penawaran yang berlaku. Server mengunci baris order, memeriksa offer_version dan deadline, lalu mencatat ACCEPTED/accepted_at.
- Penawaran dapat direvisi sebelum diterima, dengan riwayat. Versi yang sudah berubah tidak dapat disetujui dari tab lama.
- Setelah deal, item, harga, ongkir, alamat dan metode pembayaran tidak bisa diam-diam diedit. Perubahan komersial mengharuskan pembatalan dan pesanan baru; jika ada pembayaran/bukti pending, wajib penyelesaian dana terlebih dahulu. Identitas order lama dan bukti tetap disimpan.
- Perubahan katalog/promo setelah order dibuat tidak mengubah snapshot tagihan.
- Penawaran ongkir dibuat berdasarkan kondisi yang realistis. Jika ongkir nyata kemudian lebih mahal, toko tidak boleh menambah tagihan sepihak; toko menanggung selisih atau menyelesaikan perubahan secara eksplisit tanpa mengubah tagihan lama diam-diam.

## 5. Pembayaran dan deadline

### QRIS

- QRIS merchant dan nominal final baru tersedia setelah ACCEPTED.
- Pembeli mengunggah bukti ke order yang sudah ada. Order/stock tidak dibuat ulang oleh unggahan.
- Validasi gambar privat yang ada digunakan kembali: signature, decode pixel penuh, MIME, ukuran maksimum 2 MiB dan batas dimensi/pixel.
- Setiap unggahan memiliki revisi tersendiri. Admin memverifikasi proof_id/revisi yang sedang ditampilkan; jika pembeli sudah mengganti bukti, verifikasi tab admin lama ditolak.
- Admin mencocokkan merchant, nominal, waktu, dan dana masuk. Verifikasi atomik mengubah PAID/VERIFIED, tanpa pembayaran ganda.
- Tolak bukti wajib alasan; pembeli dapat unggah ulang pada order yang sama. Riwayat bukti/penolakan tidak dihapus.
- Bukti PAID/VERIFIED tidak dapat ditimpa.
- Jika dana tidak sesuai nominal, admin tidak dapat menandai transaksi lunas. Masalah pembayaran dicatat dan diselesaikan manual; tidak ada instruksi membayar nominal penuh untuk kedua kalinya.

### Cash pickup

- Setelah deal barang dapat disiapkan tanpa PAID.
- Kasir menandai lunas hanya setelah menerima uang, lalu melakukan serah terima.
- Tidak ada Cash DELIVERY.

### Deadline terpisah

- Reservasi REQUESTED/OFFERED: default 120 menit dari order dibuat; revisi tampilan/refresh tidak memperpanjangnya.
- Batas pembayaran QRIS: default 120 menit sejak penawaran diterima.
- Batas pickup Cash: mengikuti waktu pengambilan terakhir yang tertulis dalam penawaran dan disetujui pembeli, bukan disamakan dengan batas pembayaran QRIS.
- Bukti PENDING atau REJECTED yang pernah diunggah tidak otomatis membatalkan pesanan: transfer mungkin sudah terjadi. review_due_at default 24 jam dipakai sebagai penanda keterlambatan tindak lanjut, bukan pembatalan.
- Order PAID tidak kedaluwarsa otomatis. Pickup lunas yang tidak diambil memerlukan tindak lanjut toko, bukan restock otomatis.
- QRIS kedaluwarsa tanpa bukti dapat dibatalkan dan stok dilepas. Bila pembeli ternyata sudah transfer tetapi terlambat unggah, tetap ada jalur laporkan pembayaran terlambat dan kirim bukti pada order batal; tidak membuka order/mengurangi stok lagi. Admin menentukan refund atau pemenuhan baru setelah memeriksa dana.
- Expiry dijalankan sebelum membaca/mutasi order dan sebelum cek stok yang relevan, memakai lazy expiry yang sudah ada. UI menyatakan kedaluwarsa saat batas lewat, bukan menjanjikan scheduler real-time.

## 6. Persiapan, pengiriman, penerimaan

### Delivery

1. ACCEPTED + PAID + VERIFIED, tanpa masalah terbuka -> PREPARING.
2. Barang lengkap -> READY.
3. Admin memesan kurir manual lalu memasukkan layanan, referensi pemesanan/resi, dan waktu penyerahan -> SHIPPING. Pengiriman parsial tidak didukung.
4. Admin mencatat laporan kurir -> DELIVERED, dengan sumber laporan/catatan. Status ini tidak dianggap konfirmasi pembeli.
5. Pembeli yang mempunyai sesi terverifikasi menekan Barang sudah diterima setelah SHIPPING/DELIVERED. Wajib konfirmasi bahwa seluruh produk diterima.
6. Jika lunas dan tidak ada masalah terbuka, RECEIVED dan COMPLETED dicatat dalam transaksi yang sama. Tidak perlu klik selesai kedua oleh admin.
7. Alternatif offline: admin mencatat penerimaan yang benar-benar dikonfirmasi melalui telepon/pesan langsung, dengan sumber, catatan, dan waktu. Timeline jelas membedakan konfirmasi pembeli di aplikasi dari pencatatan admin.

### Pickup

1. ACCEPTED -> PREPARING -> READY; QRIS perlu dana PAID/VERIFIED sebelum persiapan dan penyerahan, Cash pickup boleh disiapkan sebelum lunas. Kasus terbuka/money-review menghalangi tindakan pemenuhan admin.
2. Pembeli melihat status Siap diambil dan batas pengambilan.
3. Kasir memeriksa pesanan/penerima, menerima uang bila Cash belum lunas, dan mencatat penyerahan lengkap.
4. PAID + PICKED_UP + tidak ada masalah terbuka -> COMPLETED atomik.

Tidak ada penyelesaian otomatis hanya karena waktu berlalu. Konfirmasi ulang/retry tidak mengganti waktu kejadian asli atau membuat dua event/dua pergerakan stok.

## 7. Masalah, pembatalan, retur dan refund

### Masalah

- Pembeli terverifikasi dapat membuka kasus: pembatalan, pembayaran, belum diterima, barang salah/rusak, atau kendala lainnya, disertai keterangan.
- Admin memberikan tanggapan, mencatat hasil penyelesaian, dan menutup kasus. Tanggapan terlihat pembeli.
- Kasus terbuka menghalangi COMPLETED dan receipt/pickup admin. Pembeli dapat mencatat fakta seluruh barang diterima, tetapi order belum selesai selama kasus terbuka. Status kurir boleh dicatat sebagai fakta tanpa menutup kasus; completion menjadi atomik saat seluruh syarat terpenuhi.
- Keluhan setelah COMPLETED tetap dapat dibuat. Riwayat transaksi tidak diubah menjadi seolah barang tidak pernah diserahkan.
- Kasus sebagian tetap terbuka sampai ada penyelesaian manual yang dijelaskan, tidak memalsukan refund/retur penuh.

### Pembatalan sebelum penyerahan

- Pembeli boleh membatalkan langsung jika belum dibayar dan belum pernah mengunggah bukti, serta barang belum diserahkan.
- Jika PAID atau bukti sedang/pernah diperiksa, pembeli mengajukan pembatalan. Admin memeriksa dana dan memutuskan, dengan alasan.
- Stok reservasi dilepas satu kali melalui transaksi yang sudah ada.
- PAID yang dibatalkan menjadi refund REQUIRED; tidak diubah menjadi UNPAID.
- Pending/rejected proof yang dibatalkan tetap mempertahankan bukti dan kasus pemeriksaan dana. Refund tidak ditandai NONE seolah dana pasti tidak masuk.

### Setelah penyerahan

- Cancel/restock langsung ditolak setelah SHIPPING/RECEIVED/PICKED_UP.
- Retur seluruh pesanan memiliki langkah disetujui, menunggu kembali, diterima toko, diperiksa, dan dituntaskan.
- Stok jual hanya bertambah setelah barang fisik kembali dan dinyatakan layak jual; barang rusak tidak otomatis ditambahkan.
- Pergerakan stok retur memakai referensi unik agar retry tidak menggandakan stok.
- Barang hilang/tidak kembali dapat diselesaikan dengan refund sesuai keputusan admin dan alasan; tidak menambah stok fiktif.

### Refund manual

- Sistem mencatat kewajiban dan hasil pengembalian dana; tidak mengirim uang otomatis.
- Refund penuh wajib nominal, alasan, metode/referensi transaksi, waktu, dan pengelola yang mencatat. Untuk pembayaran yang awalnya belum terverifikasi, dana masuk harus diklarifikasi dan tercatat lebih dahulu.
- Pengembalian dana selesai hanya setelah admin mencatat pengembalian yang benar-benar dilakukan.
- Pembeli dapat melihat status refund. paid_at, nilai tagihan dan bukti asli tidak dihapus.

## 8. Akses pembeli dan keamanan

### Passwordless

- Email diverifikasi sebelum order dibuat. Sesi pembeli disimpan server-side dengan token acak pada cookie HttpOnly, Secure produksi, SameSite yang sesuai. Default sesi 7 hari.
- Browser/perangkat baru meminta OTP ke email yang sama. Setelah berhasil, server menampilkan order yang secara eksplisit terhubung dengan identitas email terverifikasi itu.
- Akun OWNER tidak digunakan untuk sesi pembeli. Cookie shaf_sid sekarang tidak dijadikan otorisasi hanya karena format UUID benar.
- Tidak mengaitkan pesanan lama hanya berdasarkan email/nomor telepon yang diketik atau kemiripan nama.

### OTP

- Kode berlaku 10 menit, maksimum 5 percobaan per challenge; pengiriman ulang minimal 60 detik dan dibatasi per email/IP, dengan penghitung tersimpan database supaya berlaku lintas instance serverless.
- OTP bersifat sekali pakai; penyimpanan memakai HMAC/secret server dan challenge id, bukan hash biasa atas kode pendek. Konsumsi atomik, tidak dapat dipakai paralel dua kali.
- Endpoint permintaan/pemulihan memberi respons yang tidak mengungkap apakah email/ID order terdaftar. Kode, token dan email penuh tidak dicatat dalam log umum.
- Kegagalan provider ditampilkan sebagai gagal mengirim/layanan belum siap, bukan sukses palsu. Challenge yang gagal dikirim tidak mengizinkan verifikasi.

### Tautan privat

- Token acak kuat terpisah dari ID order, hanya hash yang disimpan, default 30 hari; dapat dicabut/diganti oleh pembeli terverifikasi atau pengelola.
- Token dikirim sebagai fragment URL, ditukar melalui POST, kemudian dihapus dari address bar. Tidak dikirim dalam query URL/referrer.
- Grant baca dibatasi satu order dan versi token; pencabutan menutup grant yang berasal dari token itu.
- Akses tautan menampilkan perkembangan terbatas; detail pribadi lengkap, bukti, dan aksi transaksi memerlukan email terverifikasi pemilik order.
- Halaman/API privat memakai no-store, noindex dan referrer policy yang sesuai; tidak masuk sitemap. Tidak ada cache bersama berisi order pembeli.

### Mutasi

- Verifikasi owner/buyer ownership selalu di server. ID order bukan bukti kepemilikan.
- Mutasi cookie-authenticated dilindungi pemeriksaan origin dan CSRF; payload token/login tidak masuk log audit.
- Lock baris order dan guard versi dipakai untuk approve/revise/cancel/pay/receive yang bertabrakan. Replay tetap aman tanpa mengubah timestamp asli.
- Bukti pembayaran, session, OTP, dan data akses tidak terbuka melalui API database publik/RLS.

## 9. Email transaksi dan pembaruan halaman

- Email memuat tautan akses dan ringkasan seperlunya, bukan screenshot pembayaran/data pribadi lengkap.
- Kejadian yang memerlukan tindak lanjut: order tercatat, penawaran/revisi, bukti ditolak/terverifikasi, siap diambil, dikirim, tanggapan masalah, batal/retur/refund.
- Keputusan bisnis di-commit dahulu; kegagalan email tidak membatalkan order yang sudah berhasil dibuat.
- Catatan notifikasi pending/sent/failed disimpan untuk memberi bukti provider menerima permintaan dan memungkinkan kirim ulang yang ditargetkan. Gunakan idempotency key event agar permintaan ulang tidak membuat email ganda; tidak menambahkan worker/antrian eksternal.
- Panel tidak mengklaim email sampai inbox hanya dari respons API provider. Pengujian inbox nyata dilaporkan terpisah.
- Halaman order memuat ulang saat fokus kembali dan berkala saat terbuka, plus tombol refresh. Polling berhenti ketika halaman tidak aktif; tidak memakai WebSocket. Label waktu pembaruan mencegah kesan tracking GPS real-time.

## 10. Perubahan database dan kontrak API

### Data

Migrasi **0010_buyer_commerce.sql**, setelah 0009, tanpa mengubah migrasi historis. Untuk database baru kosong, terapkan urutan 0001–0010 sekali. Untuk database populated yang sudah sampai 0009, terapkan **0010 sekali saja**, setelah backup dan izin untuk tujuan tersebut. 0010 tidak dirancang replay; jangan ulangi semua migrasi lama (replay 0004 dapat merusak fakta pembayaran/pembatalan unpaid). File migrasi tidak mengizinkan migrasi live.

- Identitas email pembeli dan sesi pembeli terverifikasi; verifikasi/OTP dan penghitung batas yang diperlukan.
- Snapshot email/produk (nama dan informasi kondisi/garansi yang tersedia saat pesan), harga item, ongkir/total final dan referensi penawaran/versi.
- Status baru, waktu penawaran/deal/persiapan/siap/serah terima, deadline reservasi/pembayaran/pickup/review, sumber konfirmasi.
- Hash akses privat dan versi pencabutan.
- Revisi bukti pembayaran dan keputusan review; migrasi bukti lama tanpa membuka file ke publik.
- Kasus pembeli, tanggapan/hasil, retur seluruh order dan disposition stok, refund serta pencatatan notifikasi.
- Constraint dan indeks untuk identitas, sesi/token, pemilikan order, status aktif/expiry, idempotensi event/pergerakan retur.

Tidak membangun event-sourcing/framework workflow generik. Transisi dibagi pada helper bisnis kecil dengan transaksi dan invariant yang jelas; audit/timeline memakai pola audit yang sudah ada dan proyeksi aman untuk pembeli.

### Endpoint pembeli (kontrak implementasi)

- GET /api/v1/buyer/access/session; POST /api/v1/buyer/access/request, /api/v1/buyer/access/verify, /api/v1/buyer/access/logout.
- GET /api/v1/buyer/orders ; GET /buyer/orders/:id.
- POST /api/v1/orders: JSON `{items,customer,fulfillment,payment,expected_total,idempotency_key,summary_ref?}` tanpa proof, sesi email pembeli terverifikasi + CSRF. expected_total adalah total produk yang ditinjau sebelum pembayaran/ongkir. Respons `{order_id,status,total,expires_at,items,replayed}`.
- POST /api/v1/buyer/orders/:id/accept: offer_version wajib.
- POST /api/v1/buyer/orders/:id/payment-proof: multipart + idempotency key.
- GET /api/v1/buyer/orders/:id/payment-proof?proof_id=…: gambar privat hanya pemilik sesi; tidak untuk grant link. Owner memakai /api/v1/orders/:id/payment-proof?proof_id=….
- POST /api/v1/buyer/orders/:id/cancel ; POST /buyer/orders/:id/receive.
- POST /api/v1/buyer/orders/:id/issues ; GET detail mencakup tanggapan/kasus milik pembeli.
- POST /api/v1/buyer/orders/:id/private-link: terbitkan/ganti tautan baca.
- POST /api/v1/order-access/exchange: tukar token privat menjadi grant baca terbatas.
- GET /api/v1/checkout/summary?ref=…: item/quantity ringkasan untuk checkout, tanpa data pribadi; memiliki ringkasan bukan hak atas order.

### Endpoint pengelola

OWNER auth tetap wajib untuk GET /api/v1/orders dan /orders/:id. POST /orders/:id/:action memakai **offer** (termasuk revisi, expected_version), **pay** (proof_id terbaru + received_amount), **reject-proof**, **prepare**, **ready**, **ship** (courier/reference), **courier-delivered** (source/note), **receipt/pickup** (source/note/all_received:true), **cancel**, **reconcile**, **issues**, **return**, **refund**, **private-link**, dan **notifications** (notification_id tertentu). Return bertahap APPROVE/RECEIVE/INSPECT/COMPLETE; refund REQUIRE/COMPLETE penuh manual. Bukan endpoint revise/inspect/restock generik.

Endpoint complete generik, delivery lama dan confirm chat/Telegram pembuat order dihapus dari kontrak/caller. Serah terima + completion atomik menggantikannya; tidak ada alias/backward-compatible bypass.

## 11. Perubahan tampilan dan berkas

### Pembeli

- app/pages/checkout.vue: form verifikasi email, pembuatan order sebelum bayar, penanganan harga berubah, redirect ke detail permanen.
- Halaman baru app/pages/pesanan/index.vue dan [id].vue: masuk tanpa password/pemulihan, daftar order, timeline, rincian final, tindakan pembeli, bukti/review, pengiriman, kasus, refund.
- app/components/storefront/StoreHeader.vue dan MarketplaceFooter.vue: menu Pesanan saya dan panduan baru.
- app/pages/index.vue, produk/[id].vue dan komponen chat yang memanggil checkout: copy/entry point konsisten. Styles mengikuti pola storefront yang ada; tidak mendesain ulang katalog.
- Composable akses pembeli terpisah dari store auth OWNER; state server menjadi sumber kebenaran.

### Pengelola

- app/pages/admin/orders/index.vue: kelompok antrean menunggu penawaran, persetujuan, pembayaran/review, persiapan, pickup/pengiriman, kasus, refund; filter dan pagination tetap.
- app/pages/admin/orders/[id].vue: penawaran final, review revisi bukti, langkah persiapan/serah terima, referensi kurir, kasus dan refund; tombol sesuai izin dan status server.
- app/utils/api-types.ts, format.ts, audit.ts: kontrak dan label baru; timeline pembeli tidak menampilkan event internal/rahasia.

### Server dan kanal

- server/utils/business.ts dan helper transaksi/akses/mail baru yang terfokus; server/utils/identity.ts tidak lagi menjadi bukti hak akses order.
- server/api/v1/orders/*, endpoint buyer/access baru, server/database/schema.ts dan migrasi baru.
- server/utils/telegram.ts, agents.ts, server/api/v1/chat/[id]/confirm.post.ts serta UI chat yang relevan: semua transaksi baru lewat checkout yang sama.
- Telegram memberi link checkout produk/rincian yang dapat direview, bukan order otomatis. Identitas Telegram tidak dianggap email terverifikasi. Teks/payload multi-item yang sudah tersedia tidak diam-diam dipangkas; kontrak checkout mampu mereview item summary yang sama.

### Konsumen terkait

- Analitik memakai basis kanonik commerce-reporting: **penjualan produk** = PAID + ACCEPTED/COMPLETED + refund NONE menurut created_at, tanpa ongkir; **dana masuk** = semua PAID menurut paid_at termasuk batal/retur, total termasuk ongkir; **refund selesai** menurut refunded_at. **Kewajiban REQUIRED, dana/refund tanpa tanggal (unallocated), jumlah RECONCILE/money-review/data uang tidak lengkap** adalah saldo/jumlah saat ini dari seluruh umur order, bukan hanya periode filter. Tanggal uang yang tidak ada tidak direka. Total tidak dibatasi top-N walau tabel produk dibatasi. Penjualan bukan otomatis laba; paid_at/bukti tidak dihapus saat refund.
- Endpoint pelanggan, dashboard dan audit menampilkan status baru secara konsisten.
- server/utils/products.ts dan endpoint/UI penghapusan produk: produk yang sudah menjadi item transaksi tidak dapat dihapus paksa sehingga item/tagihan order berubah. Jalur force yang memodifikasi transaksi dihapus; produk dinonaktifkan sebagai pengganti. Ini diperlukan agar snapshot deal/tagihan tetap valid.
- nuxt.config.ts, server/utils/config.ts, .env.example dan guard produksi: konfigurasi email dan proteksi halaman privat.
- robots/sitemap dan revalidation publik disesuaikan untuk route pesanan; stok publik di-refresh setelah reservasi/pembatalan yang relevan.

## 12. Migrasi pesanan lama

- Tidak mereset database, menghapus transaksi, membatalkan order massal, mereservasi stok ulang, atau menggandakan pengembalian stok.
- ID, item, harga, paid_at, bukti, status terminal dan waktu kejadian lama dipertahankan. Snapshot nama/info produk diisi dari data yang tersedia dan ditandai hasil migrasi, bukan diklaim sebagai kondisi historis yang belum pernah dicatat.
- COMPLETED/CANCELLED tetap terminal historis; migrasi tidak mengarang persetujuan pembeli atau penerimaan kurir.
- Order aktif yang belum punya kesepakatan/rincian lengkap masuk REVIEW. Pengelola menyelesaikan kelengkapan melalui panel: identitas penerima, metode, rincian ongkir, sumber persetujuan offline bila ada, dan status bukti/dana. Tidak ada tombol untuk melewati syarat pengiriman/serah terima baru.
- Order PAID atau bukti pending tidak disuruh membayar ulang. Total produk dan dana historis tidak diubah sepihak. Ongkir historis terpisah tetap ditandai sebagai ketentuan transaksi lama, bukan dimasukkan ke tagihan QRIS lama.
- Order yang dahulu DELIVERED diberi sumber pencatatan admin historis; bukan buyer-confirmed otomatis. Selama REVIEW, fakta waktu pengiriman/penerimaan lama tetap terlihat.
- Order lama tanpa email terverifikasi tidak otomatis muncul pada pemilik email yang kebetulan sama. Pengelola dapat mengaitkan email setelah pemeriksaan identitas/kontak yang nyata, dengan sumber/catatan dan audit; pembeli kemudian memverifikasi email itu untuk memperoleh akses.
- Pesanan CANCELLED + PAID lama ditandai refund perlu rekonsiliasi. Sistem tidak menganggap sudah refund maupun menganggap belum refund pasti. Pengelola mencatat hasil rekonsiliasi dengan referensi.
- Migration smoke sesudah integrasi **harus membuktikan** data lama dapat ditangani tanpa bypass/pergerakan stok tambahan; belum dilaporkan lulus. Migrasi 0010 tidak dijalankan pada database toko dalam pekerjaan ini.

## 13. Urutan implementasi yang disetujui

1. Kunci kontrak status, akses, tagihan/deadline dan error; tulis migration/schema/shared types serta fixture migrasi.
2. Implementasikan identitas passwordless, sesi, recovery dan akses baca privat; hubungkan mail provider dan proteksi cookie/CSRF.
3. Cutover pembuatan order/reservasi sebelum pembayaran, snapshot tagihan, penawaran versi dan deal; tambah expiry yang sesuai.
4. Implementasikan revisi bukti/review, Cash, persiapan, pickup, pengiriman, penerimaan/penyelesaian atomik.
5. Implementasikan masalah, pembatalan, pencatatan retur/stok dan refund; penanganan dana terlambat/legacy REVIEW.
6. Sambungkan halaman pembeli dan panel admin end-to-end; perbarui seluruh caller Telegram/chat, analitik, pelanggan, audit dan product deletion.
7. Perbarui tests kontrak yang berubah dan README/dokumen bisnis. Hapus alur lama, tombol/endpoint obsolete dan scaffolding pengujian sementara.
8. Jalankan verifikasi terpadu yang mencakup perubahan, lalu laporkan bukti, konfigurasi produksi yang diperlukan, dan batas verifikasi nyata.

Backend/schema menjadi prasyarat bersama. Setelah kontrak stabil, UI pembeli dan UI admin/kanal dapat dikerjakan pada pemilik file yang berbeda. Tidak ada build/test berulang di tengah pekerjaan paralel; pemeriksaan terpadu sesudah integrasi.

## 14. Kriteria penerimaan dan verifikasi

### Skenario transaksi

1. QRIS DELIVERY: verifikasi email -> order tercatat/stock reserved -> penawaran ongkir -> pembeli setuju -> bayar/upload -> verifikasi -> prepare/ready -> ship -> laporan kurir -> pembeli menerima -> COMPLETED.
2. PICKUP CASH: order/deal -> READY -> kasir menerima uang/menyerahkan -> COMPLETED; deadline pickup tidak salah memakai batas QRIS.
3. PICKUP QRIS: deal -> bukti/verifikasi -> READY -> serah terima.
4. Harga/stok berubah sebelum pembuatan order: gagal tanpa tagihan dan tanpa reservasi parsial; perubahan katalog setelah order tidak mengubah tagihan.
5. Penawaran direvisi saat tab pembeli masih lama: accept versi lama ditolak, tidak terjadi deal yang salah.
6. Bukti kurang jelas -> REJECTED -> upload ulang pada order yang sama; verifikasi revisi lama ditolak; tidak terjadi order/bayar ganda.
7. Order pending review melewati TTL tidak dibatalkan otomatis; pembayaran terlambat pada order batal dapat dilaporkan tanpa restock/reserve ganda.
8. Cancel unpaid pre-shipment mengembalikan stok sekali; cancel paid membuat kewajiban refund; refund hanya selesai setelah pencatatan pengembalian nyata.
9. Cancel setelah shipment ditolak; barang retur tidak menambah stok sebelum kembali/diperiksa; barang hilang/rusak tidak menghasilkan stok jual fiktif.
10. Laporan delivered kurir tidak otomatis menjadi penerimaan pembeli; kasus terbuka menghalangi complete; konfirmasi offline admin mempunyai sumber/catatan.

### Akses dan kegagalan

11. Reload dan perangkat baru dapat membuka kembali pesanan setelah email terverifikasi; sesi A tidak dapat membaca/memutasi order B.
12. ID + telepon tanpa kredensial tidak memberi akses; tautan privat tidak memberi hak aksi transaksi; token lama yang dicabut tidak lagi membuka data.
13. OTP expired/salah/terpakai dan percobaan paralel ditolak; send limits berlaku lintas instance; endpoint tidak mengungkap keberadaan akun/order.
14. Cross-origin/CSRF mutasi ditolak; detail/proof/token tidak masuk cache publik/sitemap/log umum.
15. Request timeout/retry pembuatan order, accept, proof, receipt, cancel/refund/restock tidak menggandakan order, nominal, stok atau waktu kejadian.
16. Email gagal tidak menghapus order yang committed; UI menyatakan status pengiriman email yang benar; pengguna dapat kirim ulang tanpa membuat transaksi baru.
17. Migrasi fixture lama: jumlah/nilai transaksi, pembayaran dan stok tidak berubah; REVIEW dan refund rekonsiliasi berfungsi tanpa data historis palsu.
18. Telegram tidak lagi membuat order legacy; summary multi-item tetap dapat direview dalam checkout yang sama.
19. Penghapusan paksa produk tidak mengubah order/tagihan yang sudah disetujui.

### Cara pembuktian

- Adaptasi tests perilaku lifecycle/pembayaran yang terdampak dan helper runtime/client/fixture; nama/kumpulan aktual mengikuti integrasi. Daftar ini cara pembuktian, bukan klaim tests sudah tersedia/lulus.
- Tambah regression tests hanya untuk batas otorisasi, konkurensi/versi, stock/refund dan migrasi yang belum tertangkap. Tidak menguji salinan teks/tombol semata.
- Jalankan kumpulan test yang terdampak sekali setelah integrasi, lint/typecheck sesuai scripts proyek, dan build untuk perubahan runtime/route/config yang diperlukan.
- Browser nyata dengan dua sesi terpisah pembeli/pengelola: jalankan jalur utama, reload/pemulihan, review ulang, penerimaan dan kasus/refund; screenshot pada desktop dan layar sempit.
- Pengujian memakai database PostgreSQL disposable dan email sink lokal; tidak memakai transaksi toko untuk smoke.
- Satu verifikasi inbox nyata pada alamat yang diizinkan setelah provider dikonfigurasi dan pengiriman nyata diizinkan. Respons API provider bukan bukti inbox.
- README, .env.example, docs/Dokumen-Shaf-Store.md dan docs/BMC-Shaf-Store.md diperbarui agar urutan bayar, ongkir, akses dan serah terima tidak bertentangan dengan implementasi.

## 15. Definisi selesai dan izin

Selesai berarti jalur pembeli-pengelola dapat dijalankan end-to-end, semua caller lama dipindahkan, data lama aman, dan skenario relevan di atas mempunyai bukti verifikasi. Bukan hanya halaman/endpoint scaffold.

Approval mengizinkan kode, tests, file migrasi dan dokumentasi pada lingkup ini. **Tidak** mengizinkan migrasi database toko, deployment produksi, pembelian domain/layanan atau email ke pembeli nyata. Implementasi lokal tidak memerlukan konfirmasi ulang atas keputusan yang telah disetujui. Verifikasi terpadu dilakukan setelah integrasi; hasil checks/inbox yang belum diamati tidak diklaim.
