-- 0011 �?" kompatibilitas checkout/admin lama setelah migrasi 0010.
--
-- MASALAH: 0010 mengubah status pra-bayar 'CONFIRMED' menjadi 'REVIEW' dan
-- mengganti CHECK constraint dengan daftar status alur dua arah
-- (REQUESTED/OFFERED/ACCEPTED/REVIEW/...). Checkout web yang dipakai sekarang
-- masih membuat order langsung 'CONFIRMED' (server/utils/business.ts), sehingga
-- setiap pesanan baru gagal di constraint `ck_order_status`.
--
-- SOLUSI: izinkan 'CONFIRMED' hidup berdampingan dengan status alur baru, dan
-- kembalikan order lama hasil migrasi (legacy_review = true) ke 'CONFIRMED'
-- supaya bisa diproses lagi dari halaman admin yang masih memakai alur lama.
--
-- Kolom `delivery_status` TIDAK dihidupkan kembali. Sumber kebenaran tetap
-- `fulfillment_status`; API lama menurunkan `delivery_status` di
-- server/utils/business.ts (legacyDeliveryStatus).
--
-- Aman diulang. Dijalankan via: psql "$DATABASE_URL" -f server/database/migrations/0011_legacy_order_compat.sql

BEGIN;

ALTER TABLE orders DROP CONSTRAINT IF EXISTS ck_order_status;
ALTER TABLE orders ADD CONSTRAINT ck_order_status CHECK (
  status IN ('REQUESTED', 'OFFERED', 'ACCEPTED', 'REVIEW', 'CONFIRMED', 'COMPLETED', 'CANCELLED', 'RETURNED')
);

-- 0010 menandai order lama sebagai REVIEW untuk rekonsiliasi. Selama checkout
-- legacy masih aktif, order tersebut harus kembali terlihat sebagai order aktif.
UPDATE orders SET status = 'CONFIRMED'
WHERE status = 'REVIEW' AND legacy_review = true;

COMMIT;
