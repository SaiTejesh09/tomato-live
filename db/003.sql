-- A single statement per queue attempt keeps order and rider locks entirely
-- inside PostgreSQL. The caller is an async worker, never the status handler.
-- Haversine is monotone over Earth's distance range. Compare the intermediate
-- value directly, avoiding inverse trig and square roots for every candidate.
CREATE FUNCTION haversine_term(a point, b point) RETURNS double precision
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT sin(radians(a[1]-b[1])/2)^2
       + cos(radians(a[1])) * cos(radians(b[1])) * sin(radians(a[0]-b[0])/2)^2
$$;

CREATE FUNCTION dispatch_next(max_meters integer) RETURNS boolean
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  job record;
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

  -- Search the full radius after an expiration or miss, or on a local surge.
  IF NOT FOUND AND job.misses=0 AND max_meters>2000 THEN
    IF NOT EXISTS (
      SELECT FROM dispatch_jobs j JOIN orders o ON o.id=j.order_id
      WHERE j.run_at<=statement_timestamp() AND o.demo_id IS NOT DISTINCT FROM job.demo_id
        AND haversine_term(o.pickup,origin)<=sin(max_meters/12742000.0)^2
      LIMIT 1 OFFSET 9
    ) THEN radius_m := 2000; END IF;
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
