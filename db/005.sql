-- A point in velocity space (east, north) in m/s, with no travel history.
ALTER TABLE positions ADD COLUMN velocity point;
CREATE OR REPLACE FUNCTION update_speed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  dt double precision;
  sample double precision;
  dx double precision;
BEGIN
  NEW.seen_at := clock_timestamp();
  dt := extract(epoch FROM NEW.seen_at-OLD.seen_at);
  NEW.velocity := NULL;
  IF dt>20 THEN
    NEW.speed_mps := NULL;
  ELSIF dt>=2 THEN
    sample := meters(OLD.pos,NEW.pos)/dt;
    IF sample<=20 THEN
      NEW.speed_mps := .75*coalesce(OLD.speed_mps,5.56)+.25*greatest(2.5,least(10.0,sample));
      -- Exclude stopped riders, GPS drift, and implausible jumps from traffic.
      IF sample BETWEEN 1 AND 14 THEN
        dx := (NEW.pos)[0]-(OLD.pos)[0];
        dx := dx-360*round(dx/360);
        NEW.velocity := point(dx*cos(radians((NEW.pos)[1]))*111195/dt,
                               ((NEW.pos)[1]-(OLD.pos)[1])*111195/dt);
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Same workspace only. Never return a rider ID or coordinates to the client.
CREATE FUNCTION nearby_flow(owner_id uuid, origin point) RETURNS jsonb
LANGUAGE sql STABLE STRICT AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_array(x,y,vx,vy)),'[]'::jsonb)
  FROM (
    SELECT p.pos[0] x,p.pos[1] y,p.velocity[0] vx,p.velocity[1] vy
    FROM positions p JOIN riders r ON r.id=p.rider_id
    WHERE p.rider_id<>owner_id AND p.velocity IS NOT NULL
      AND p.seen_at>statement_timestamp()-interval '30 seconds'
      AND r.demo_id IS NOT DISTINCT FROM (SELECT demo_id FROM riders WHERE id=owner_id)
      AND p.pos <@ box(point(origin[0] - 0.1,origin[1] - 0.03),
                       point(origin[0] + 0.1,origin[1] + 0.03))
      AND meters(origin,p.pos)<=2500
    ORDER BY p.pos <-> origin,p.rider_id LIMIT 64
  ) sample
$$;
