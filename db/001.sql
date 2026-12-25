CREATE TYPE role_name AS ENUM ('customer','restaurant','rider','admin');
CREATE TYPE order_state AS ENUM ('PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED');
CREATE TYPE offer_state AS ENUM ('OPEN','ASSIGNED','EXPIRED','RELEASED');

CREATE TABLE actors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role role_name NOT NULL,
  -- PostgreSQL points store longitude as x and latitude as y.
  home point NOT NULL
);
CREATE TABLE riders (
  id uuid PRIMARY KEY REFERENCES actors,
  capacity int NOT NULL CHECK (capacity BETWEEN 1 AND 10),
  reserved int NOT NULL DEFAULT 0 CHECK (reserved BETWEEN 0 AND capacity)
);
CREATE TABLE positions (
  rider_id uuid PRIMARY KEY REFERENCES riders,
  pos point NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT clock_timestamp()
) WITH (fillfactor=80);
CREATE INDEX positions_geo ON positions USING gist(pos);
CREATE INDEX positions_fresh ON positions(seen_at);

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES actors,
  restaurant_id uuid NOT NULL REFERENCES actors,
  idem_key text NOT NULL,
  request_hash text NOT NULL,
  total int NOT NULL CHECK(total > 0),
  items jsonb NOT NULL,
  pickup point NOT NULL,
  dropoff point NOT NULL,
  status order_state NOT NULL DEFAULT 'PLACED',
  paid_at timestamptz,
  rider_id uuid REFERENCES riders,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  status_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  assigned_at timestamptz,
  UNIQUE(customer_id, idem_key),
  CHECK (status IN ('PLACED','CANCELLED') OR paid_at IS NOT NULL),
  CHECK (status NOT IN ('PICKED_UP','DELIVERED') OR rider_id IS NOT NULL),
  CHECK ((assigned_at IS NULL) = (rider_id IS NULL))
);
CREATE INDEX orders_customer ON orders(customer_id,created_at DESC);
CREATE INDEX orders_active_rider ON orders(rider_id) WHERE status IN ('READY','PICKED_UP');
CREATE INDEX orders_ops ON orders(status_at) WHERE status NOT IN ('DELIVERED','CANCELLED');
CREATE TABLE payments (
  event_id text PRIMARY KEY,
  order_id uuid UNIQUE NOT NULL REFERENCES orders,
  amount int NOT NULL CHECK(amount>0),
  received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE dispatch_jobs (
  order_id uuid PRIMARY KEY REFERENCES orders,
  run_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  misses int NOT NULL DEFAULT 0
);
CREATE INDEX jobs_due ON dispatch_jobs(run_at,order_id);
CREATE TABLE offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders,
  rider_id uuid NOT NULL REFERENCES riders,
  state offer_state NOT NULL DEFAULT 'OPEN',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '30 seconds'
);
CREATE UNIQUE INDEX one_live_offer ON offers(order_id) WHERE state IN ('OPEN','ASSIGNED');
CREATE INDEX rider_offers ON offers(rider_id,expires_at) WHERE state='OPEN';
CREATE INDEX offer_history ON offers(order_id,rider_id,expires_at DESC);

-- Count promises as well as accepted loads. OPEN -> ASSIGNED costs no extra slot.
CREATE FUNCTION account_slot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    UPDATE riders SET reserved=reserved+1 WHERE id=NEW.rider_id AND reserved<capacity;
    IF NOT FOUND THEN RAISE EXCEPTION 'No capacity' USING ERRCODE='23514'; END IF;
  ELSIF OLD.state IN ('OPEN','ASSIGNED') AND NEW.state IN ('EXPIRED','RELEASED') THEN
    UPDATE riders SET reserved=reserved-1 WHERE id=OLD.rider_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER reserve_slot AFTER INSERT OR UPDATE OF state ON offers
FOR EACH ROW EXECUTE FUNCTION account_slot();

CREATE FUNCTION meters(a point,b point) RETURNS double precision
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT 12742000 * asin(sqrt(least(1.0,
    sin(radians(a[1]-b[1])/2)^2 +
    cos(radians(a[1])) * cos(radians(b[1])) * sin(radians(a[0]-b[0])/2)^2)))
$$;

-- Always notify at commit, including when another replica handled the write.
CREATE FUNCTION order_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('tracking',NEW.id::text);
  -- A changed stop also affects the ETA of the other orders on this route.
  IF NEW.rider_id IS NOT NULL THEN
    PERFORM pg_notify('tracking',id::text) FROM orders
      WHERE rider_id=NEW.rider_id AND status IN ('READY','PICKED_UP') AND id<>NEW.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER track_order AFTER UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION order_changed();
