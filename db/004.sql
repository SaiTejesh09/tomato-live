-- Ephemeral counters shared by all API instances using this database.
-- Unlogged tables survive application restarts and may reset on a DB crash.
CREATE UNLOGGED TABLE request_windows (
  bucket text PRIMARY KEY,
  hits integer NOT NULL,
  reset_at timestamptz NOT NULL
) WITH (fillfactor=75);
CREATE INDEX windows_expiration ON request_windows(reset_at);

-- Keep only a rolling speed estimate on the latest location. No GPS history.
ALTER TABLE positions ADD COLUMN speed_mps double precision;
CREATE FUNCTION update_speed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  dt double precision;
  sample double precision;
BEGIN
  -- Measure the interval after acquiring the per-rider row lock.
  NEW.seen_at := clock_timestamp();
  dt := extract(epoch FROM NEW.seen_at-OLD.seen_at);
  IF dt>20 THEN
    NEW.speed_mps := NULL;
  ELSIF dt>=2 THEN
    sample := meters(OLD.pos,NEW.pos)/dt;
    IF sample<=20 THEN
      NEW.speed_mps := .75*coalesce(OLD.speed_mps,5.56)+.25*greatest(2.5,least(10.0,sample));
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER smooth_rider_speed BEFORE UPDATE OF pos ON positions
FOR EACH ROW EXECUTE FUNCTION update_speed();

CREATE OR REPLACE FUNCTION dispatch_next(max_meters integer) RETURNS boolean
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  job record;
  nearby_jobs integer;
  available_slots integer;
  chosen uuid;
  deadline timestamptz;
  radius_m integer := max_meters;
  origin point;
  dx double precision;
  dy double precision;
  search_box box;
  cutoff double precision;
BEGIN
  SELECT o.id, o.status, o.rider_id, o.pickup, o.demo_id, j.misses INTO job
  FROM dispatch_jobs j JOIN orders o ON o.id=j.order_id
  WHERE j.run_at<=statement_timestamp()
  ORDER BY j.run_at,j.order_id LIMIT 1 FOR UPDATE OF o,j SKIP LOCKED;
  IF NOT FOUND THEN RETURN false; END IF;
  IF job.status<>'READY' OR job.rider_id IS NOT NULL THEN
    DELETE FROM dispatch_jobs WHERE order_id=job.id;
    RETURN true;
  END IF;

  origin := job.pickup;
  UPDATE offers SET state='EXPIRED'
  WHERE order_id=job.id AND state='OPEN' AND expires_at<=clock_timestamp();

  -- Widen early if fresh local slots cannot absorb the backlog.
  -- Stop at ten orders and at most nine eligible riders. One local
  -- order still gets the cheap 2 km search and a 500 ms wider retry.
  IF NOT FOUND AND job.misses=0 AND max_meters>2000 THEN
    SELECT count(*) INTO nearby_jobs FROM (
      SELECT FROM dispatch_jobs j JOIN orders o ON o.id=j.order_id
      WHERE j.run_at<=statement_timestamp() AND o.demo_id IS NOT DISTINCT FROM job.demo_id
        AND haversine_term(o.pickup,origin)<=sin(max_meters/12742000.0)^2
      LIMIT 10
    ) demand;
    IF nearby_jobs<2 THEN
      radius_m := 2000;
    ELSIF nearby_jobs<10 THEN
      SELECT coalesce(sum(free),0) INTO available_slots FROM (
        SELECT r.capacity-r.reserved AS free FROM riders r
        JOIN positions p ON p.rider_id=r.id
        WHERE r.demo_id IS NOT DISTINCT FROM job.demo_id AND r.reserved<r.capacity
          AND p.seen_at>statement_timestamp()-interval '60 seconds'
          AND haversine_term(origin,p.pos)<=sin(2000.0/12742000.0)^2
        LIMIT nearby_jobs
      ) supply;
      IF available_slots>=nearby_jobs THEN radius_m := 2000; END IF;
    END IF;
  END IF;

  -- Conservatively bound longitude even near the poles or the date line.
  dy := radius_m / 111190.0;
  dx := dy / cos(radians(least(90.0,abs(origin[1])+dy)));
  IF abs(origin[0])+dx>=180 THEN dx := 360; END IF;
  search_box := box(point(origin[0]-dx,origin[1]-dy),point(origin[0]+dx,origin[1]+dy));
  cutoff := sin(radius_m / 12742000.0)^2;

  WITH history AS (
    SELECT rider_id,max(expires_at) AS last_offer FROM offers
    WHERE order_id=job.id GROUP BY rider_id
  )
  SELECT r.id INTO chosen FROM positions p JOIN riders r ON p.rider_id=r.id
  LEFT JOIN history h ON h.rider_id=r.id
  WHERE p.pos <@ search_box AND r.demo_id IS NOT DISTINCT FROM job.demo_id
    AND p.seen_at>statement_timestamp()-interval '60 seconds'
    AND r.reserved<r.capacity AND haversine_term(origin,p.pos)<=cutoff
    AND (h.last_offer IS NULL OR h.last_offer<=statement_timestamp()-interval '30 seconds')
  ORDER BY h.last_offer ASC NULLS FIRST,haversine_term(origin,p.pos),r.id
  LIMIT 1 FOR UPDATE OF r SKIP LOCKED;

  IF FOUND THEN
    -- The insert trigger reserves capacity before releasing the rider lock.
    INSERT INTO offers(order_id,rider_id) VALUES(job.id,chosen) RETURNING expires_at INTO deadline;
    UPDATE dispatch_jobs SET run_at=deadline,misses=0 WHERE order_id=job.id;
  ELSE
    UPDATE dispatch_jobs SET misses=misses+1,
      run_at=clock_timestamp()+least(misses+1,4)*interval '500 milliseconds'
    WHERE order_id=job.id;
  END IF;
  RETURN true;
END $$;
