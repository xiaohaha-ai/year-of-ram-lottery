// Read only the activity preview saved by this browser. No network requests or credentials.
window.readLotteryPreview = async function (path) {
  const [view, search] = path.split('?');
  if (view === 'session') return { configured: true, authenticated: true, mode: 'pages' };
  const saved = JSON.parse(localStorage.getItem(demoKey) || 'null');
  // The original H5 appends two starter prizes on first visit, then prepends actual draws.
  const draws = (saved?.records || []).slice(0, -2);
  const who = { id: '本浏览器', nickname: '体验用户', joined: saved?.records?.at(-1)?.created_at, last_draw: saved?.day, draws: draws.length };
  const day = stamp => new Date(new Date(stamp).getTime() + 8 * 3600000).toISOString().slice(0, 10);
  const today = day(Date.now());
  const prizes = demoNames.map((name, slot) => ({ name, slot, issued: draws.filter(r => r.slot === slot).length }));
  if (view === 'prizes') return prizes;
  if (view === 'overview') {
    const trend = Array.from({ length: 7 }, (_, i) => {
      const date = day(Date.now() - (6 - i) * 86400000);
      return { date, count: draws.filter(r => day(r.created_at) === date).length };
    });
    return { activity: 'ACTIVE', users: Number(Boolean(saved)), total: draws.length, today: trend.at(-1).count, pending: 0, trend, prizes };
  }
  const params = new URLSearchParams(search);
  const q = (params.get('q') || '').trim().toLowerCase();
  let rows = view === 'users' ? (saved ? [who] : []) : view === 'shipping' ? [] : draws.map(r => ({ ...r, nickname: who.nickname }));
  if (view === 'records' && params.get('kind')) rows = rows.filter(r => (r.slot === 1) === (params.get('kind') === 'coupon'));
  rows = rows.filter(r => [r.nickname, r.id, r.record_id, r.coupon_code].some(v => String(v || '').toLowerCase().includes(q)));
  const page = Math.max(1, Math.min(Math.ceil(rows.length / 20), parseInt(params.get('page'), 10) || 1));
  return { rows: rows.slice((page - 1) * 20, page * 20), total: rows.length, page, page_size: 20 };
};
