import { createRoot } from 'react-dom/client';
import { useEffect, useRef, useState, type ReactNode, type FormEvent } from 'react';
import {
  LayoutDashboard,
  Motorbike,
  History,
  ArrowUpRight,
  Plus,
  Package,
  Clock3,
  CircleCheckBig,
  Search,
  SlidersHorizontal,
  MapPin,
  Pause,
  Play,
  ChevronRight,
  ArrowRight,
  Check,
  LoaderCircle,
  ChevronDown,
  RotateCcw,
  BookOpen,
  Sparkles,
  X,
  Send,
  Store,
  House,
  CircleAlert,
  MessageCircle,
  RefreshCw,
} from 'lucide-react';
import {
  api,
  area,
  areas,
  code,
  coords,
  dishes,
  eta,
  merchants,
  names,
  nextPoint,
  prices,
  rupees,
  statusNames,
  targets,
  terminal,
  time,
  watchOrder,
  type Board,
  type Order,
  type Rider,
  type Session,
} from './data.js';
import { Avatar, Food } from './art.js';
import { CityMap } from './city.js';
import './style.css';

const sessionKey = 'tomato.board.v1';
const pages = ['Dispatch', 'Riders', 'Activity'];
const navIcons = [LayoutDashboard, Motorbike, History];
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Connection failed');
function Status({ o }: { o: Order }) {
  return (
    <span className={'status ' + o.status}>
      <i />
      {o.offer_id ? 'Offered' : statusNames[o.status]}
    </span>
  );
}
function Dialog({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const el = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = el.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={el}
      onCancel={close}
      onClick={(e) => {
        if (e.target === el.current) close();
      }}
      aria-label={title}
    >
      <div className="dialogbody">
        <div className="flex between">
          <h2>{title}</h2>
          <button className="icon" onClick={close} aria-label="Close">
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
const saved = () => {
  try {
    const s = JSON.parse(sessionStorage.getItem(sessionKey) ?? 'null');
    return s && Date.parse(s.expires) > Date.now() + 10000 ? s : null;
  } catch {
    return null;
  }
};
function OfferClock({ until }: { until: string }) {
  const left = () => Math.max(0, Math.ceil((Date.parse(until) - Date.now()) / 1000));
  const [seconds, setSeconds] = useState(left);
  useEffect(() => {
    const t = setInterval(() => setSeconds(left()), 500);
    return () => clearInterval(t);
  }, [until]);
  return (
    <div className="kv offerTime">
      <span>
        <Clock3 />
        Offer expires
      </span>
      <b>{seconds ? seconds + ' s' : 'Checking next rider…'}</b>
    </div>
  );
}
function Dashboard() {
  const [session, setSession] = useState<Session | null>(saved);
  const [board, setBoard] = useState<Board | null>(null);
  const [selected, select] = useState('');
  const [tab, setTab] = useState(0),
    [filter, filterBy] = useState('Active'),
    [query, search] = useState('');
  const [popup, show] = useState(''),
    [menu, toggle] = useState('');
  const [riderId, focusRider] = useState('');
  const [problem, error] = useState(''),
    [busy, setBusy] = useState(false),
    [motion, animate] = useState(true),
    [live, streaming] = useState(false),
    [speed, setSpeed] = useState(1);
  const [notice, tell] = useState('');
  const [reload, start] = useState(0);
  const latest = useRef<Board | null>(null),
    version = useRef(0);
  const sessionRef = useRef(session);
  const motionLock = useRef(false);
  const [store, setStore] = useState(0),
    [address, to] = useState(0),
    [qty, howMany] = useState(1);
  const [message, write] = useState(''),
    [reply, answer] = useState<{ answer: string; provider: string; delay_reason: string } | null>(null);
  const newKey = useRef(crypto.randomUUID());
  const orders = board?.orders ?? [],
    fleet = board?.riders ?? [];
  const merchant = (o: Order) => session!.restaurants.findIndex((a) => a.id === o.restaurant_id);
  const person = (r: Rider) => fleet.findIndex((a) => a.id === r.id);
  const assigned = (o: Order) => fleet.find((r) => r.id === o.rider_id);
  const active = orders.filter((o) => !terminal(o));
  const withEta = active.filter((o) => o.eta_seconds);
  const average = withEta.length
    ? Math.ceil(withEta.reduce((sum, o) => sum + o.eta_seconds!, 0) / withEta.length / 60)
    : 0;
  const counts = {
    Active: active.length,
    Preparing: orders.filter((o) => o.status === 'ACCEPTED').length,
    Ready: orders.filter((o) => o.status === 'READY').length,
    'On the way': orders.filter((o) => o.status === 'PICKED_UP').length,
    Placed: orders.filter((o) => o.status === 'PLACED').length,
    Delivered: orders.filter((o) => o.status === 'DELIVERED').length,
    Cancelled: orders.filter((o) => o.status === 'CANCELLED').length,
    All: orders.length,
  };
  const shown = orders
    .filter(
      (o) => filter === 'All' || (filter === 'Active' ? !terminal(o) : statusNames[o.status] === filter),
    )
    .filter((o) =>
      [code(o), o.id, merchants[merchant(o)], area(o)]
        .join(' ')
        .toLowerCase()
        .includes(query.toLowerCase().trim()),
    );
  const order =
    shown.find((o) => o.id === selected) ??
    (popup ? orders.find((o) => o.id === selected) : undefined) ??
    shown[0] ??
    orders.find((o) => o.id === selected) ??
    orders[0];
  async function refresh(s = sessionRef.current) {
    if (!s) return;
    const n = ++version.current;
    const result = await api<Board>('demo/board', s.customer);
    if (n !== version.current || s !== sessionRef.current) return;
    result.riders = s.riders.map((a) => result.riders.find((r) => r.id === a.id)!);
    latest.current = result;
    setBoard(result);
  }
  function reset() {
    sessionStorage.removeItem(sessionKey);
    sessionRef.current = null;
    setSession(null);
    setBoard(null);
    latest.current = null;
    show('');
    toggle('');
    select('');
    error('');
    filterBy('Active');
    search('');
    setTab(0);
    start((v) => v + 1);
  }
  useEffect(() => {
    let dead = false;
    (async () => {
      const s = sessionRef.current ?? (await api<Session>('demo/session', undefined, {}));
      if (dead) return;
      sessionStorage.setItem(sessionKey, JSON.stringify(s));
      sessionRef.current = s;
      setSession(s);
      await refresh(s);
    })().catch((e) => error(errText(e)));
    return () => {
      dead = true;
    };
  }, [reload]);
  useEffect(() => {
    if (!session || !board) return;
    const id = setInterval(async () => {
      if (document.hidden || motionLock.current) return;
      motionLock.current = true;
      try {
        await Promise.all(
          (latest.current?.riders ?? []).map(async (r, i) => {
            const stop = r.stops[0];
            const p = motion && stop ? nextPoint(r.location, stop.location, 4 * speed) : r.location;
            await api('riders/' + r.id + '/location', session.riders[i], p);
          }),
        );
        await refresh(session);
      } catch (e) {
        if (sessionRef.current === session) error(errText(e));
      } finally {
        motionLock.current = false;
      }
    }, 5000);
    return () => clearInterval(id);
  }, [session, !!board, motion, speed]);
  useEffect(() => {
    if (!session || !order || terminal(order)) return;
    const c = new AbortController();
    streaming(false);
    void watchOrder(
      order,
      session,
      c.signal,
      (snap) => {
        if (c.signal.aborted) return;
        setBoard(
          (old) =>
            old && {
              ...old,
              orders: old.orders.map((o) => (o.id === snap.id ? { ...o, ...snap } : o)),
              riders: old.riders.map((r) =>
                r.id === snap.rider_id && snap.location ? { ...r, location: snap.location } : r,
              ),
            },
        );
      },
      streaming,
    );
    return () => {
      c.abort();
      streaming(false);
    };
  }, [session, order?.id, order && terminal(order)]);
  useEffect(() => {
    const waiting = board?.orders.filter((o) => o.status === 'READY' && !o.rider_id);
    if (!waiting?.length) return;
    const wait = Math.min(
      ...waiting.map((o) =>
        o.expires_at ? Math.max(750, Date.parse(o.expires_at) - Date.now() + 200) : 750,
      ),
    );
    const t = setTimeout(() => void refresh().catch((e) => error(errText(e))), wait);
    return () => clearTimeout(t);
  }, [board]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => tell(''), 3500);
    return () => clearTimeout(t);
  }, [notice]);
  useEffect(() => {
    const outside = (e: MouseEvent) => {
      if (!(e.target as Element).closest('.dropdown')) toggle('');
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') toggle('');
    };
    document.addEventListener('click', outside);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('click', outside);
      document.removeEventListener('keydown', esc);
    };
  }, []);
  function open(which: string) {
    toggle('');
    show(which);
    answer(null);
    write('');
    error('');
  }
  function seeRider(r: Rider) {
    focusRider(r.id);
    open('rider');
  }
  function choose(o: Order, detail = false) {
    select(o.id);
    if (detail) open('detail');
  }
  function pickTab(i: number) {
    setTab(i);
    toggle('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  async function task(fn: () => Promise<unknown>, success = '') {
    if (busy) return;
    setBusy(true);
    error('');
    try {
      await fn();
      if (success) tell(success);
    } catch (e) {
      error(errText(e));
      await refresh().catch(() => {});
    } finally {
      setBusy(false);
    }
  }
  async function change(o: Order, action: string) {
    const s = session!;
    const actor = s.riders.find((a) => a.id === (o.offered_to || o.rider_id));
    if (action === 'PAY') await api('demo/pay/' + o.id, s.customer, {});
    else if (action === 'CLAIM')
      await api('riders/' + actor!.id + '/offers/' + o.offer_id + '/accept', actor, {});
    else
      await api(
        'orders/' + o.id + '/status',
        action === 'CANCELLED' && o.status === 'PLACED'
          ? s.customer
          : ['PICKED_UP', 'DELIVERED'].includes(action)
            ? actor
            : s.restaurants[merchant(o)],
        { status: action },
      );
    await refresh();
    if (['CANCELLED', 'DELIVERED'].includes(action)) filterBy(statusNames[action]);
  }
  function next(o: Order): [string, string] {
    if (!o.paid && o.status === 'PLACED') return ['PAY', 'Simulate payment'];
    if (o.status === 'PLACED') return ['ACCEPTED', 'Accept as restaurant'];
    if (o.status === 'ACCEPTED') return ['READY', 'Mark food ready'];
    if (o.status === 'READY' && !o.rider_id)
      return o.offer_id ? ['CLAIM', 'Accept rider offer'] : ['', 'Finding a rider…'];
    if (o.status === 'READY') return ['PICKED_UP', 'Confirm pickup'];
    if (o.status === 'PICKED_UP') return ['DELIVERED', 'Mark delivered'];
    return ['', ''];
  }
  async function create(e: FormEvent) {
    e.preventDefault();
    await task(async () => {
      const made = await api<Order>(
        'orders',
        session!.customer,
        {
          restaurant_id: session!.restaurants[store].id,
          delivery_location: coords(targets[address]),
          items: [{ name: dishes[store], quantity: qty, unit_price: prices[store] * 100 }],
        },
        newKey.current,
      );
      await refresh();
      select(made.id);
      pickTab(0);
      filterBy('Active');
      search('');
      open('detail');
    }, 'Order placed');
  }
  const support = (question: string) =>
    void task(async () => {
      if (!question.trim()) return;
      answer(null);
      write(question);
      const response = await api<{ answer: string; provider: string; delay_reason: string }>(
        'support/ask',
        session!.customer,
        { order_id: order.id, question },
      );
      answer(response);
    });
  const alerts = problem && (
    <div role="alert" className="error">
      <CircleAlert size={17} />
      {problem}
      <button onClick={() => error('')} aria-label="Dismiss">
        <X size={16} />
      </button>
    </div>
  );
  const chooser = (key: string) => toggle(menu === key ? '' : key);
  const tabs = pages.map((p, i) => {
    const Icon = navIcons[i];
    return (
      <button key={p} className={tab === i ? 'selected' : ''} onClick={() => pickTab(i)}>
        <Icon size={18} />
        {p}
      </button>
    );
  });
  const header = (
    <header>
      <div className="shell top">
        <button className="brand" onClick={() => pickTab(0)}>
          <img src="/tomato.svg" alt="" />
          Tomato<span>Live</span>
        </button>
        <nav>{tabs}</nav>
        <div className="end">
          <a href="/docs" target="_blank" rel="noreferrer" className="docs">
            API docs <ArrowUpRight size={16} />
          </a>
          <div className="dropdown">
            <button
              onClick={() => chooser('profile')}
              className="profile"
              aria-label="Demo workspace options"
              aria-expanded={menu === 'profile'}
            >
              <b>OP</b>
              <ChevronDown size={15} />
            </button>
            {menu === 'profile' && (
              <div className="popover">
                <strong>Demo workspace</strong>
                <p>Private to this tab. Orders and riders are simulated on the live API.</p>
                <button onClick={() => open('reset')}>
                  <RotateCcw />
                  Reset demo
                </button>
                <a href="/docs" target="_blank">
                  <BookOpen />
                  API docs
                </a>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
  if (!session || !board || !order)
    return (
      <>
        {header}
        <main className="shell loading">
          {problem ? (
            <>
              {alerts}
              <button className="primary" onClick={reset}>
                Start a new demo
              </button>
            </>
          ) : (
            <>
              <LoaderCircle className="spin" /> Connecting to dispatch…
            </>
          )}
        </main>
      </>
    );
  const rider = assigned(order);
  const focused = fleet.find((r) => r.id === riderId);
  const label = merchant(order);
  const [action, actionLabel] = next(order);
  const stats = [
    { title: 'Active orders', value: active.length, suffix: '', icon: Package, tone: 'coral' },
    {
      title: 'Online riders',
      value: fleet.filter((r) => r.online).length,
      suffix: '',
      icon: Motorbike,
      tone: 'mint',
    },
    {
      title: 'Avg. ETA',
      value: average || '—',
      suffix: average ? 'min' : '',
      icon: Clock3,
      tone: 'gold',
    },
    { title: 'Delivered', value: counts.Delivered, suffix: '', icon: CircleCheckBig, tone: 'violet' },
  ];
  const clickMetric = (i: number) => {
    if (i === 1) {
      pickTab(1);
      return;
    }
    pickTab(0);
    search('');
    const target = i === 3 ? 'Delivered' : i === 2 ? 'On the way' : 'Active';
    filterBy(target);
    const top = orders.find((o) =>
      target === 'Active' ? !terminal(o) : statusNames[o.status] === target,
    );
    if (top) select(top.id);
  };
  const showOrder = (o: Order) => {
    pickTab(0);
    filterBy(terminal(o) ? statusNames[o.status] : 'Active');
    search('');
    choose(o, true);
  };
  return (
    <>
      {header}
      <main className="shell">
        <section className="titlebar">
          <div>
            <h1>{['Live dispatch', 'Rider fleet', 'Order activity'][tab]}</h1>
            <div className="subhead">
              <MapPin size={15} /> Bengaluru
              <span className="sep" /> <span className="demo">Demo workspace</span>
            </div>
          </div>
          <div className="actions">
            <div className="control">
              <button
                title={motion ? 'Pause rider movement' : 'Resume rider movement'}
                onClick={() => animate(!motion)}
              >
                {motion ? (
                  <Pause size={15} fill="currentColor" />
                ) : (
                  <Play size={15} fill="currentColor" />
                )}
                {motion ? 'Pause' : 'Resume'}
                <span className="extra"> simulation</span>
              </button>
              <div className="dropdown">
                <button aria-label="Simulation speed" onClick={() => chooser('speed')}>
                  {speed}× <ChevronDown size={13} />
                </button>
                {menu === 'speed' && (
                  <div className="popover speeds">
                    {[1, 3, 8].map((n) => (
                      <button
                        key={n}
                        onClick={() => {
                          setSpeed(n);
                          toggle('');
                        }}
                      >
                        {n}× speed{n === speed && <Check />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <button
              className="primary"
              onClick={() => {
                newKey.current = crypto.randomUUID();
                howMany(1);
                open('new');
              }}
            >
              <Plus size={18} />
              New order
            </button>
          </div>
        </section>
        {!popup && alerts}
        <section className="stats">
          {stats.map(({ icon: Icon, title, value, tone, suffix }, i) => (
            <button key={title} onClick={() => clickMetric(i)} className="stat">
              <span className={'statIcon ' + tone}>
                <Icon />
              </span>
              <span>
                <small>{title}</small>
                <strong>
                  {value}
                  {suffix && <em> {suffix}</em>}
                </strong>
              </span>
            </button>
          ))}
        </section>
        {tab === 0 && (
          <div className="workspace">
            <aside>
              <div className="listhead">
                <div className="flex between">
                  <h2>
                    Orders <span>{shown.length}</span>
                  </h2>
                  <div className="dropdown">
                    <button
                      className="filter"
                      onClick={() => chooser('filter')}
                      aria-expanded={menu === 'filter'}
                    >
                      <SlidersHorizontal size={15} />
                      {filter}
                      <ChevronDown size={14} />
                    </button>
                    {menu === 'filter' && (
                      <div className="popover filters">
                        {Object.entries(counts).map(([f, n]) => (
                          <button
                            key={f}
                            onClick={() => {
                              filterBy(f);
                              toggle('');
                              const top = orders.find(
                                (o) =>
                                  f === 'All' ||
                                  (f === 'Active' ? !terminal(o) : statusNames[o.status] === f),
                              );
                              if (top) select(top.id);
                            }}
                          >
                            {f} <span>{n}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                <label className="search">
                  <Search size={17} />
                  <input
                    placeholder="Search orders or restaurants"
                    aria-label="Search orders or restaurants"
                    value={query}
                    onChange={(e) => search(e.target.value)}
                  />
                  {query && (
                    <button aria-label="Clear search" onClick={() => search('')}>
                      <X size={15} />
                    </button>
                  )}
                </label>
              </div>
              <div className="orderlist">
                {shown.map((o) => (
                  <button
                    key={o.id}
                    className={'order ' + (order.id === o.id ? 'chosen' : '')}
                    aria-pressed={order.id === o.id}
                    onClick={() => {
                      choose(o);
                      if (window.matchMedia('(max-width: 790px)').matches)
                        document
                          .querySelector('.map')
                          ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }}
                    onDoubleClick={() => choose(o, true)}
                  >
                    <Food index={merchant(o)} />
                    <span className="info">
                      <b>{merchants[merchant(o)]}</b>
                      <small>
                        {code(o)} <span>·</span> {area(o)}
                      </small>
                    </span>
                    <span className="statuscol">
                      <Status o={o} />
                      <small>{o.eta_seconds ? eta(o.eta_seconds) : time(o.status_at)}</small>
                    </span>
                  </button>
                ))}
                {!shown.length && (
                  <div className="empty">
                    No matching orders
                    <button
                      onClick={() => {
                        search('');
                        filterBy('All');
                      }}
                    >
                      Show all orders
                    </button>
                  </div>
                )}
              </div>
            </aside>
            <CityMap order={order} live={live} rider={rider} fleet={fleet} openRider={seeRider}>
              <div className="selection">
                <button
                  className="riderSummary"
                  onClick={() => (rider ? seeRider(rider) : open('detail'))}
                >
                  {rider ? <Avatar index={person(rider)} /> : <Food index={label} />}
                  <span className="info">
                    <b>{rider ? names[person(rider)] : merchants[label]}</b>
                    <small>
                      {rider
                        ? terminal(order)
                          ? statusNames[order.status]
                          : rider.load === 2
                            ? 'Batched route'
                            : 'Assigned rider'
                        : statusNames[order.status]}{' '}
                      · {code(order)}
                    </small>
                  </span>
                </button>
                <div className="delivery">
                  <small>{terminal(order) ? 'Closed' : 'Est. arrival'}</small>
                  <b>{terminal(order) ? time(order.status_at) : eta(order.eta_seconds)}</b>
                </div>
                <button
                  className="chat"
                  title="Ask about this order"
                  aria-label="Ask AI support"
                  onClick={() => open('support')}
                >
                  <MessageCircle size={19} />
                </button>
                <button className="dark" onClick={() => open('detail')}>
                  <span className="extra">View </span>details <ArrowRight size={16} />
                </button>
              </div>
            </CityMap>
          </div>
        )}
        {tab === 1 && (
          <section className="sheet">
            <h2>
              Riders <span>{fleet.length}</span>
            </h2>
            <div className="fleet">
              {fleet.map((r, i) => (
                <button className="member" key={r.id} onClick={() => seeRider(r)}>
                  <Avatar index={i} />
                  <span className="info">
                    <b>{names[i]}</b>
                    <small>
                      <i className={'dot ' + (r.online ? 'green' : '')} />
                      {r.online ? (r.load ? 'On delivery' : 'Available') : 'Offline'}
                    </small>
                  </span>
                  <span className="load">
                    {r.load} / {r.capacity} slots
                  </span>
                  <ChevronRight size={17} />
                </button>
              ))}
            </div>
          </section>
        )}
        {tab === 2 && (
          <section className="sheet">
            <div className="flex between">
              <h2>Order updates and delays</h2>
              <button className="filter" onClick={() => task(() => refresh())}>
                <RefreshCw size={15} />
                Refresh
              </button>
            </div>
            {[...orders]
              .sort((a, b) => Date.parse(b.status_at) - Date.parse(a.status_at))
              .map((o) => (
                <button className="member" key={o.id} onClick={() => showOrder(o)}>
                  <Food index={merchant(o)} />
                  <span className="info">
                    <b>{merchants[merchant(o)]}</b>
                    <small>
                      {code(o)} · {rupees(o)} · {o.paid ? 'Paid' : 'Unpaid'}
                    </small>
                  </span>
                  <span className="statuscol">
                    <Status o={o} />
                    {o.delay_reason && !terminal(o) && o.delay_reason !== 'NO_CONFIRMED_DELAY' && (
                      <small className="reason">
                        {o.delay_reason.replaceAll('_', ' ').toLowerCase()}
                      </small>
                    )}
                  </span>
                  <small>{time(o.status_at)} IST</small>
                  <ChevronRight size={17} />
                </button>
              ))}
          </section>
        )}
        <footer>
          <span>
            <i className={'dot ' + (!problem ? 'green' : '')} />
            {problem ? 'Check connection' : 'Connected to API'}
          </span>
          <span>Simulated routes · Positions refresh every 5s</span>
        </footer>
      </main>
      {popup && (
        <Dialog
          title={
            popup === 'new'
              ? 'New order'
              : popup === 'rider'
                ? 'Rider details'
                : popup === 'reset'
                  ? 'Reset demo?'
                  : popup === 'support'
                    ? 'Order support'
                    : 'Order details'
          }
          close={() => show('')}
        >
          {alerts}
          {popup === 'reset' && (
            <>
              <p>
                Open a fresh demo fleet in this tab. Your current simulated orders will no longer appear
                here.
              </p>
              <button onClick={reset} className="primary full">
                Reset demo
              </button>
            </>
          )}
          {popup === 'new' && (
            <form onSubmit={create}>
              <label>
                Restaurant
                <select value={store} onChange={(e) => setStore(+e.target.value)}>
                  {merchants.map((n, i) => (
                    <option key={n} value={i}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <div className="line">
                <Food index={store} />
                <span className="info">
                  <b>{dishes[store]}</b>
                  <small>₹{prices[store]} each</small>
                </span>
                <div className="qty">
                  <button
                    type="button"
                    aria-label="Remove item"
                    disabled={qty <= 1}
                    onClick={() => howMany(qty - 1)}
                  >
                    −
                  </button>
                  {qty}
                  <button
                    type="button"
                    aria-label="Add item"
                    disabled={qty >= 10}
                    onClick={() => howMany(qty + 1)}
                  >
                    +
                  </button>
                </div>
              </div>
              <label>
                Deliver to
                <select value={address} onChange={(e) => to(+e.target.value)}>
                  {areas.map((n, i) => (
                    <option key={n} value={i}>
                      {n}, Bengaluru
                    </option>
                  ))}
                </select>
              </label>
              <p>Payment is simulated. No real charges will be made.</p>
              <button className="primary full" disabled={busy}>
                Place order · ₹{qty * prices[store]}
              </button>
            </form>
          )}
          {popup === 'rider' && focused && (
            <>
              <div className="line">
                <Avatar index={person(focused)} />
                <span className="info">
                  <b>{names[person(focused)]}</b>
                  <small>
                    {focused.online ? 'Online' : 'Offline'} · {focused.load} of {focused.capacity} slots
                    used
                  </small>
                </span>
              </div>
              <h3>Route stops</h3>
              {focused.stops.map((s) => {
                const o = orders.find((x) => x.id === s.order_id)!;
                return (
                  <button key={s.action + s.order_id} className="member" onClick={() => showOrder(o)}>
                    {s.action === 'pickup' ? <Store /> : <House />}
                    <span className="info">
                      <b>{s.action === 'pickup' ? merchants[merchant(o)] : area(o)}</b>
                      <small>
                        {s.action === 'pickup' ? 'Pickup' : 'Delivery'} · {code(o)}
                      </small>
                    </span>
                    {eta(s.eta_seconds)}
                    <ChevronRight size={16} />
                  </button>
                );
              })}
              {!focused.stops.length && <p>This rider has no assigned stops.</p>}
              {orders
                .filter((o) => o.offered_to === focused.id)
                .map((o) => (
                  <button key={o.id} className="primary full" onClick={() => showOrder(o)}>
                    Review offer {code(o)}
                  </button>
                ))}
            </>
          )}
          {['detail', 'support'].includes(popup) && (
            <div className="line">
              <Food index={label} />
              <span className="info">
                <b>{merchants[label]}</b>
                <small title={order.id}>
                  {code(order)} · {rupees(order)} · {order.paid ? 'Paid' : 'Unpaid'}
                </small>
              </span>
              <Status o={order} />
            </div>
          )}
          {popup === 'detail' && (
            <>
              <div className="kv">
                <span>
                  <MapPin />
                  Drop-off
                </span>
                <b>{area(order)}</b>
              </div>
              <div className="kv">
                <span>
                  <Motorbike />
                  Rider
                </span>
                <b>
                  {rider
                    ? names[person(rider)]
                    : order.offered_to
                      ? 'Offered to ' + names[fleet.findIndex((r) => r.id === order.offered_to)]
                      : 'Unassigned'}
                </b>
              </div>
              <div className="kv">
                <span>
                  <Clock3 />
                  ETA
                </span>
                <b>{eta(order.eta_seconds)}</b>
              </div>
              {order.eta_basis === 'local_traffic' && (
                <p className="traffic-note">
                  ETA includes nearby rider speeds
                  {order.traffic_adjustment_seconds
                    ? ' (' +
                      (order.traffic_adjustment_seconds > 0 ? '+' : '') +
                      order.traffic_adjustment_seconds +
                      ' s)'
                    : ''}
                  .
                </p>
              )}
              {order.expires_at && !order.rider_id && (
                <OfferClock key={order.offer_id} until={order.expires_at} />
              )}
              <button className="askbutton" onClick={() => open('support')}>
                <Sparkles size={17} />
                Ask about this order
                <ChevronRight size={15} />
              </button>
              {actionLabel && (
                <button
                  disabled={!action || busy}
                  className="primary full"
                  onClick={() => task(() => change(order, action))}
                >
                  {busy ? <LoaderCircle className="spin" /> : actionLabel}
                </button>
              )}
              {['PLACED', 'ACCEPTED'].includes(order.status) && (
                <button
                  className="cancel"
                  disabled={busy}
                  onClick={() => task(() => change(order, 'CANCELLED'))}
                >
                  Cancel order
                </button>
              )}
            </>
          )}
          {popup === 'support' && (
            <>
              <div className="chips">
                {['Where is my order?', 'Why is it late?'].map((q) => (
                  <button disabled={busy} key={q} onClick={() => support(q)}>
                    {q}
                  </button>
                ))}
              </div>
              {busy && <p>Checking your order…</p>}
              {reply && (
                <div className="response">
                  <b>
                    <Sparkles size={16} />
                    {reply.provider === 'gemini' ? 'Gemini' : 'Local support'}
                  </b>
                  <p>{reply.answer}</p>
                  <small>{reply.delay_reason.replaceAll('_', ' ').toLowerCase()}</small>
                </div>
              )}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  support(message);
                }}
              >
                <label className="search ask">
                  <input
                    value={message}
                    aria-label="Order question"
                    maxLength={500}
                    placeholder="Ask about this order…"
                    onChange={(e) => write(e.target.value)}
                  />
                  <button aria-label="Send" disabled={busy || !message.trim()}>
                    <Send size={18} />
                  </button>
                </label>
              </form>
              <button className="cancel" onClick={() => open('detail')}>
                Back to order
              </button>
            </>
          )}
        </Dialog>
      )}
      {notice && !popup && (
        <div role="status" className="toast">
          {notice}
        </div>
      )}
    </>
  );
}
createRoot(document.getElementById('root')!).render(<Dashboard />);
