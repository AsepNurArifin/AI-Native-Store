BEGIN;

CREATE TABLE buyers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), email VARCHAR(255) NOT NULL UNIQUE,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT now(), CONSTRAINT ck_buyer_email CHECK (email = lower(trim(email)))
);
CREATE TABLE buyer_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), buyer_id UUID NOT NULL REFERENCES buyers(id) ON DELETE CASCADE,
  token_hash VARCHAR(64) NOT NULL UNIQUE, csrf_hash VARCHAR(64) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ix_buyer_sessions_expiry ON buyer_sessions(expires_at);
CREATE TABLE buyer_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), email VARCHAR(255) NOT NULL, code_hash VARCHAR(64) NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5), sent_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL, consumed_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ix_buyer_challenge_email ON buyer_challenges(email, created_at DESC);
CREATE TABLE buyer_rate_limits (
  key VARCHAR(150) PRIMARY KEY, window_start TIMESTAMPTZ NOT NULL, count INTEGER NOT NULL DEFAULT 0 CHECK(count >= 0)
);

ALTER TABLE orders ADD COLUMN buyer_id UUID REFERENCES buyers(id);
ALTER TABLE orders ADD COLUMN buyer_email VARCHAR(255);
ALTER TABLE orders ADD COLUMN product_amount NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN shipping_fee NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK(shipping_fee >= 0);
ALTER TABLE orders ADD COLUMN fulfillment_status VARCHAR(16) NOT NULL DEFAULT 'NOT_READY';
ALTER TABLE orders ADD COLUMN offer_version INTEGER NOT NULL DEFAULT 0 CHECK(offer_version >= 0);
ALTER TABLE orders ADD COLUMN offer JSONB;
ALTER TABLE orders ADD COLUMN offered_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN accepted_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN preparing_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN ready_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN received_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN picked_up_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN confirmation_source TEXT;
ALTER TABLE orders ADD COLUMN reservation_expires_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN payment_expires_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN pickup_expires_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN review_due_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN cancellation_reason TEXT;
ALTER TABLE orders ADD COLUMN refund_status VARCHAR(16) NOT NULL DEFAULT 'NONE';
ALTER TABLE orders ADD COLUMN refund_amount NUMERIC(14,2);
ALTER TABLE orders ADD COLUMN refund_reference TEXT;
ALTER TABLE orders ADD COLUMN refund_method TEXT;
ALTER TABLE orders ADD COLUMN refund_reason TEXT;
ALTER TABLE orders ADD COLUMN refunded_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN return_status VARCHAR(16) NOT NULL DEFAULT 'NONE';
ALTER TABLE orders ADD COLUMN return_detail JSONB NOT NULL DEFAULT '{}';
ALTER TABLE orders ADD COLUMN legacy_review BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE orders ADD COLUMN money_review_required BOOLEAN NOT NULL DEFAULT false;

-- Preserve existing money, shipment timestamps, stock movements and terminal history.
UPDATE orders SET product_amount = total_amount,
  fulfillment_status = CASE WHEN status='COMPLETED' AND fulfillment->>'method'='PICKUP' THEN 'PICKED_UP'
    WHEN delivery_status IN ('SHIPPING','DELIVERED') THEN delivery_status ELSE 'NOT_READY' END,
  confirmation_source = CASE WHEN delivery_status='DELIVERED' OR status='COMPLETED' THEN 'HISTORICAL_ADMIN' ELSE NULL END,
  refund_status = CASE WHEN status='CANCELLED' AND payment_status='PAID' THEN 'RECONCILE' ELSE 'NONE' END,
  money_review_required = (
  status = 'CANCELLED'
  AND (payment_status = 'PAID' OR COALESCE(payment_review IN ('PENDING','REJECTED'), false))),
  legacy_review = true,
  status = CASE WHEN status='CONFIRMED' THEN 'REVIEW' ELSE status END;
ALTER TABLE orders DROP COLUMN delivery_status;
ALTER TABLE orders ALTER COLUMN status SET DEFAULT 'REQUESTED';
ALTER TABLE orders ADD CONSTRAINT ck_order_status CHECK(status IN ('REQUESTED','OFFERED','ACCEPTED','REVIEW','COMPLETED','CANCELLED','RETURNED'));
ALTER TABLE orders ADD CONSTRAINT ck_fulfillment_status CHECK(fulfillment_status IN ('NOT_READY','PREPARING','READY','SHIPPING','DELIVERED','RECEIVED','PICKED_UP'));
ALTER TABLE orders ADD CONSTRAINT ck_refund_status CHECK(refund_status IN ('NONE','REQUIRED','COMPLETED','RECONCILE'));
ALTER TABLE orders ADD CONSTRAINT ck_return_status CHECK(return_status IN ('NONE','APPROVED','RECEIVED','INSPECTED','COMPLETED'));
ALTER TABLE orders ADD CONSTRAINT ck_money_nonnegative CHECK(product_amount >= 0 AND total_amount >= 0 AND (refund_amount IS NULL OR refund_amount >= 0));
CREATE INDEX ix_orders_buyer_created ON orders(buyer_id,created_at DESC);
CREATE INDEX ix_orders_fulfillment ON orders(fulfillment_status,created_at DESC);

ALTER TABLE order_items ADD COLUMN product_name TEXT;
ALTER TABLE order_items ADD COLUMN product_snapshot JSONB NOT NULL DEFAULT '{}';
ALTER TABLE order_items ADD COLUMN snapshot_source VARCHAR(16) NOT NULL DEFAULT 'ORIGINAL';
UPDATE order_items oi SET product_name=p.name, product_snapshot=p.specification, snapshot_source='MIGRATED'
  FROM products p WHERE p.id=oi.product_id;
ALTER TABLE order_items ALTER COLUMN product_name SET NOT NULL;
ALTER TABLE order_items ADD CONSTRAINT ck_snapshot_source CHECK(snapshot_source IN ('ORIGINAL','MIGRATED'));

-- Upgrade the existing private image table without copying/deleting its image bytes.
ALTER TABLE order_payment_proofs DROP CONSTRAINT order_payment_proofs_pkey;
ALTER TABLE order_payment_proofs ADD COLUMN id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY;
ALTER TABLE order_payment_proofs ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0);
ALTER TABLE order_payment_proofs ADD COLUMN request_key VARCHAR(64);
ALTER TABLE order_payment_proofs ADD COLUMN digest VARCHAR(64);
ALTER TABLE order_payment_proofs ADD COLUMN review_status VARCHAR(8) NOT NULL DEFAULT 'PENDING';
ALTER TABLE order_payment_proofs ADD COLUMN review_note TEXT;
ALTER TABLE order_payment_proofs ADD COLUMN reviewed_at TIMESTAMPTZ;
UPDATE order_payment_proofs p SET request_key='migrated:'||p.id::text,
  digest=encode(digest(p.data,'sha256'),'hex'),
  review_status=COALESCE(o.payment_review,'PENDING'), review_note=o.payment_review_note,
  reviewed_at=CASE WHEN o.payment_review='VERIFIED' THEN o.paid_at ELSE NULL END
  FROM orders o WHERE o.id=p.order_id;
ALTER TABLE order_payment_proofs ALTER COLUMN request_key SET NOT NULL;
ALTER TABLE order_payment_proofs ALTER COLUMN digest SET NOT NULL;
ALTER TABLE order_payment_proofs ADD CONSTRAINT ck_proof_review CHECK(review_status IN ('PENDING','REJECTED','VERIFIED'));
CREATE UNIQUE INDEX uq_proof_revision ON order_payment_proofs(order_id,revision);
CREATE UNIQUE INDEX uq_proof_request ON order_payment_proofs(order_id,request_key);

CREATE TABLE order_offers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK(version > 0), payload JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_order_offer_version UNIQUE(order_id,version)
);
CREATE TABLE order_issues (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  kind VARCHAR(24) NOT NULL, message TEXT NOT NULL, status VARCHAR(12) NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','CLOSED')),
  response TEXT, resolution TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), closed_at TIMESTAMPTZ
);
CREATE INDEX ix_order_issues_open ON order_issues(order_id,status);
CREATE TABLE order_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  type VARCHAR(40) NOT NULL, actor VARCHAR(10) NOT NULL CHECK(actor IN ('OWNER','BUYER','SYSTEM')),
  message TEXT NOT NULL, detail JSONB NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ix_order_events_order ON order_events(order_id,created_at);
CREATE TABLE order_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  event_id UUID REFERENCES order_events(id), email VARCHAR(255) NOT NULL, subject TEXT NOT NULL, message TEXT NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','SENT','FAILED')),
  provider_id TEXT, error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), sent_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX uq_notification_event ON order_notifications(event_id) WHERE event_id IS NOT NULL;
CREATE INDEX ix_order_notifications_pending ON order_notifications(order_id,status);
CREATE TABLE order_access_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  token_hash VARCHAR(64) NOT NULL UNIQUE, version INTEGER NOT NULL CHECK(version>0), expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ix_order_access_tokens_order ON order_access_tokens(order_id,version);
CREATE TABLE order_access_grants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  token_id UUID NOT NULL REFERENCES order_access_tokens(id) ON DELETE CASCADE,
  token_hash VARCHAR(64) NOT NULL UNIQUE, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Money/status migrations must not invent a buyer identity or stock movement.
INSERT INTO order_events(order_id,type,actor,message,detail)
 SELECT id,'HISTORY_MIGRATED','SYSTEM','Riwayat sebelum perubahan alur; identitas dan serah terima belum diverifikasi oleh pembeli di aplikasi.',
   jsonb_build_object('source','HISTORICAL_ADMIN','requires_review',legacy_review) FROM orders;

-- Private application data is accessible only through authorized server endpoints.
-- Each stock release/whole-order return has at most one movement per item.
CREATE UNIQUE INDEX uq_order_stock_reversal ON inventory_transactions(reference_type,reference_id,product_id)
  WHERE reference_type IN ('CANCELLATION','RETURN');

DO $$
DECLARE tab TEXT;
BEGIN
  FOREACH tab IN ARRAY ARRAY['buyers','buyer_sessions','buyer_challenges','buyer_rate_limits','order_offers','order_issues','order_events','order_notifications','order_access_tokens','order_access_grants'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC',tab);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN EXECUTE format('REVOKE ALL ON %I FROM anon',tab); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN EXECUTE format('REVOKE ALL ON %I FROM authenticated',tab); END IF;
  END LOOP;
END $$;
COMMIT;
