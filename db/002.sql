-- An evaluator has a null pool. A browser session has its own expiring pool.
CREATE TABLE demos (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '4 hours');
ALTER TABLE actors ADD COLUMN demo_id uuid REFERENCES demos;
ALTER TABLE riders ADD COLUMN demo_id uuid REFERENCES demos;
ALTER TABLE orders ADD COLUMN demo_id uuid REFERENCES demos;
CREATE INDEX demo_actors ON actors(demo_id) WHERE demo_id IS NOT NULL;
CREATE INDEX demo_riders ON riders(demo_id) WHERE demo_id IS NOT NULL;
CREATE INDEX demo_orders ON orders(demo_id,created_at DESC) WHERE demo_id IS NOT NULL;
CREATE INDEX demo_expiry ON demos(expires_at);
