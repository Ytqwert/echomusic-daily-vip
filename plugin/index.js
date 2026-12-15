// SPDX-License-Identifier: GPL-3.0-only
// EchoMusic loads one ES module from a Blob URL. No imports, private client or API keys.
const OFFSET = 8 * 3600000;
const PREFS = 'preferences-v1';
const STALE = Symbol('session changed');
const pad = (n) => String(n).padStart(2, '0');
const chinaISO = (ms = Date.now()) => new Date(ms + OFFSET).toISOString();
export const chinaDay = (ms = Date.now()) => chinaISO(ms).slice(0, 10);
const timeNow = () => chinaISO().slice(11, 19);
const object = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const shortTime = (ms) => (ms ? chinaISO(ms).slice(0, 16).replace('T', ' ') : '');
const validDay = (s) =>
  /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;

// All offset-free Kugou dates use China Standard Time, even on a PC in another zone.
export function parseTime(value) {
  const s = String(value ?? '').trim();
  if (/^\d{10}$|^\d{13}$/.test(s)) {
    const ms = Number(s) * (s.length === 10 ? 1000 : 1);
    return ms > 0 ? ms : 0;
  }
  const m = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d\d:\d\d)(?::(\d\d)(\.\d+)?)?(Z|[+-]\d\d:?\d\d)?)?$/.exec(s);
  if (!m || !validDay(m[1]) || m[1].startsWith('0000')) return 0;
  const ms = Date.parse(
    m[1] + 'T' + (m[2] || '00:00') + ':' + (m[3] || '00') + (m[4] || '') + (m[5] || '+08:00'),
  );
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}
function serverDate(payload) {
  const src = payload?.data ?? payload;
  const candidates = object(src)
    ? [src.now, src.time, src.timestamp, src.server_time, src.serverTime]
    : [src];
  for (const n of candidates) {
    const ms = parseTime(n);
    if (ms) return chinaDay(ms);
  }
  return '';
}

class CheckError extends Error {
  constructor(message, code = '', stop = false) {
    super(message);
    this.code = code;
    this.stop = stop;
  }
}
const numberCode = (value) =>
  /^-?\d{1,10}$/.test(String(value)) && Number(value) !== 0 ? String(value) : '';
const unwrap = (v) => (object(v?.body) && (v.status == null || Number(v.status) >= 100) ? v.body : v);
function codeOf(p) {
  return (
    [p?.error_code, p?.err_code, p?.errcode, p?.errorCode, p?.code]
      .map(numberCode)
      .find((c) => c && c !== '200') || ''
  );
}
function failure(stage, error) {
  const envelope = error?.response ?? error;
  const p = unwrap(envelope);
  const code = codeOf(p) || codeOf(p?.data) || codeOf(error?.body) || codeOf(error);
  // Never pass raw network messages, URLs, profile details or exceptions to toasts/logs.
  const raw = [p?.msg, p?.message, p?.error_msg, p?.errmsg, p?.error, error?.message]
    .filter((x) => typeof x === 'string')
    .join(' ');
  let reason = '未确认结果，请刷新核对';
  let stop = false;
  if (code === '20028' || /风控|验证|安全检查|操作频繁|captcha/i.test(raw)) {
    reason = '需要验证，请在手机端处理';
    stop = true;
  } else if (code === '20018' || /登录|登陆|未授权|expired|unauthorized/i.test(raw)) {
    reason = '登录状态异常，请重新登录';
    stop = true;
  } else if (/酷狗 API|未声明/.test(raw)) reason = '宿主未开放所需接口';
  else if (error instanceof Error && !code) reason = '请求中断，请刷新核对';
  return new CheckError(stage + (code ? '（' + code + '）' : '') + ' · ' + reason, code, stop);
}
export function datesOfMonth(payload, day) {
  const raw = payload?.data?.list ?? (Array.isArray(payload?.data) ? payload.data : payload?.list);
  if (!Array.isArray(raw)) throw new CheckError('未识别当月记录，已暂停领取');
  const month = day.slice(0, 7);
  const dates = new Set();
  for (const item of raw) {
    const text = String(object(item) ? (item.day ?? item.date ?? item.receive_day ?? '') : item).trim();
    const ymd = /^(\d{4})[-/]?(\d{1,2})[-/]?(\d{1,2})(?:[ T].*)?$/.exec(text);
    let date = '';
    if (ymd) date = ymd[1] + '-' + pad(ymd[2]) + '-' + pad(ymd[3]);
    else if (/^\d{1,2}$/.test(text)) date = month + '-' + pad(text);
    else if (/^\d{10}$|^\d{13}$/.test(text) && parseTime(text)) date = chinaDay(parseTime(text));
    if (!validDay(date)) throw new CheckError('未识别领取日期，已暂停领取');
    if (date.startsWith(month) && date <= day) dates.add(date);
  }
  return [...dates].sort();
}

// null = unknown product data. An explicit empty product list means no active product.
export function products(data, now = Date.now()) {
  const list = data?.busi_vip;
  function find(type) {
    if (!Array.isArray(list)) return null;
    const entries = list.filter((p) => p?.product_type === type && Number(p.is_vip) === 1);
    const end = Math.max(0, ...entries.map((p) => parseTime(p.vip_end_time)));
    return { active: entries.length > 0 && (!end || end > now), end };
  }
  return { music: find('tvip'), concept: find('svip') };
}
export function changeOf(before, after) {
  if (!before || !after || !after.active) return '';
  if (before.end && after.end) return after.end > before.end ? '已延长' : '';
  if (!before.active) return '已生效';
  return '';
}
function safeProduct(p) {
  return object(p) &&
    typeof p.active === 'boolean' &&
    Number.isSafeInteger(p.end) &&
    p.end >= 0 &&
    p.end < 253402300800000
    ? { active: p.active, end: p.end }
    : null;
}

// Keep the v0.1 key so an update cannot replay a write already attempted today.
async function dailyKey(id) {
  const bytes = new TextEncoder().encode('daily-vip:v1:' + id);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return 'day-' + Array.from(digest.slice(0, 12), (n) => n.toString(16).padStart(2, '0')).join('');
}
const steps = ['none', 'sending', 'accepted', 'already', 'record', 'unknown', 'failed'];
export function readDay(data, date) {
  const v = object(data) && data.date === date ? data : {};
  const m = {
    v: 2,
    date,
    claim: 'none',
    upgrade: 'none',
    claimCode: '',
    upgradeCode: '',
    musicBefore: null,
    conceptBefore: null,
    blocked: '',
    at: '',
  };
  if (v.v === 2) {
    for (const step of ['claim', 'upgrade']) {
      m[step] = steps.includes(v[step]) ? v[step] : 'unknown';
      if (m[step] === 'sending') m[step] = 'unknown';
      m[step + 'Code'] = numberCode(v[step + 'Code']);
    }
    m.musicBefore = safeProduct(v.musicBefore);
    m.conceptBefore = safeProduct(v.conceptBefore);
    m.blocked = ['verify', 'login'].includes(v.blocked) ? v.blocked : '';
    m.at = /^\d\d:\d\d:\d\d$/.test(v.at) ? v.at : '';
  } else {
    if (v.received === true) m.claim = 'record';
    else if (v.accepted === true) m.claim = 'accepted';
    else if (v.attempted === true) m.claim = 'unknown';
    if (v.upgraded === true) m.upgrade = 'accepted';
    else if (v.upgradeTried === true) m.upgrade = 'unknown';
  }
  return m;
}
const hasClaim = (m) => ['record', 'already', 'accepted'].includes(m.claim);
const confirmedClaim = (m) => m.claim === 'record' || m.claim === 'already';
export function needsAction(m, upgrade) {
  if (m.blocked) return false;
  return m.claim === 'none' || (upgrade && hasClaim(m) && m.upgrade === 'none');
}
function stepLabel(m, kind, after) {
  const key = kind === 'music' ? 'claim' : 'upgrade';
  const status = m[key],
    code = m[key + 'Code'];
  const tag = code ? ' (' + code + ')' : '';
  const change = changeOf(m[kind + 'Before'], after);
  if (change) return change;
  if (status === 'record') return '已领取';
  if (status === 'already') return (key === 'claim' ? '提示已领' : '无需重复') + tag;
  if (status === 'accepted') return '已受理，待核对';
  if (status === 'sending') return '提交中';
  if (status === 'failed') return '未完成' + tag;
  if (status === 'unknown') return '待核对' + tag;
  return '';
}
export function summary(m, snapshot, upgrade) {
  const change = changeOf(m.conceptBefore, snapshot.concept);
  if (m.blocked)
    return [
      '今日已暂停',
      m.blocked === 'login' ? '请检查登录状态。' : '请在手机端完成验证或签到。',
      'warn',
    ];
  if (['failed', 'unknown', 'sending'].includes(m.claim))
    return ['领取未确认', '今日不重复提交，请刷新状态核对。', 'warn'];
  if (!hasClaim(m)) return ['今天尚未领取', '会先查询本月记录，再决定是否领取。', 'idle'];
  if (m.claim === 'accepted') return ['领取待核对', '请求已受理，月记录尚未同步。', 'warn'];
  if (change) return ['概念会员' + change, '今天的畅听领取和概念会员状态已核对。', 'ok'];
  if (m.upgrade === 'already') return ['今日已领', '升级接口提示无需重复，未确认新增时长。', 'ok'];
  if (m.upgrade === 'accepted')
    return ['续期待核对', '升级已受理，尚未看到概念会员到期时间延长。', 'warn'];
  if (m.upgrade !== 'none') return ['已领 · 升级未确认', '请刷新状态核对，今日不重复提交。', 'warn'];
  return upgrade
    ? ['已领 · 待升级', '今天还没有尝试升级，原有会员有效时也可尝试。', 'idle']
    : ['今日已领', '已关闭升级，仅核对畅听记录。', 'ok'];
}

// Run under one account revision and one Beijing date. Check the lease again after
// each await. Mark each mutation BEFORE sending, including manual runs.
export async function checkDay(io, mode) {
  const { api, mark: m, guard, save, show } = io;
  const mutating = mode === 'auto' || mode === 'manual';
  const out = {
    days: null,
    snapshot: { music: null, concept: null },
    writes: [],
    warning: '',
    recordSeen: false,
  };
  const commit = async (patch) => {
    guard();
    Object.assign(m, patch);
    await save({ ...m });
    guard();
  };
  async function call(label, method, ...args) {
    guard();
    let p;
    try {
      p = unwrap(await api[method](...args));
    } catch (e) {
      guard();
      throw failure(label, e);
    }
    guard();
    if (!p || (p.status != null && Number(p.status) !== 1) || codeOf(p) || codeOf(p?.data))
      throw failure(label, p);
    return p;
  }
  async function records() {
    const p = await call('领取记录', 'getVipMonthRecord');
    out.days = datesOfMonth(p, m.date);
    out.recordSeen = out.days.includes(m.date);
    if (out.recordSeen && m.claim !== 'record') await commit({ claim: 'record' });
  }
  async function detail() {
    const p = await call('会员状态', 'getUserVipDetail');
    if (!object(p.data ?? p)) throw new CheckError('无法解析会员状态');
    out.snapshot = products(p.data ?? p);
  }
  async function send(step) {
    const base = step === 'claim';
    const label = base ? '领取畅听' : '升级概念会员';
    const before = base ? 'music' : 'concept';
    if (m[step] !== 'none') return;
    show(label + '中', base ? '正在提交今天的领取请求。' : '正在尝试今天的免费升级。');
    await commit({ [step]: 'sending', [before + 'Before']: out.snapshot[before], at: timeNow() });
    guard();
    out.writes.push(step);
    let result = 'accepted',
      code = '';
    try {
      const p = base ? await call(label, 'claimDayVip', m.date) : await call(label, 'upgradeDayVip');
      if (Number(p.status) !== 1) throw failure(label, p);
    } catch (e) {
      if (e === STALE) throw e;
      code = e.code || '';
      if (!e.stop && code === (base ? '131001' : '297002')) {
        result = 'already';
      } else {
        await commit({ [step]: code ? 'failed' : 'unknown', [step + 'Code']: code });
        throw e;
      }
    }
    await commit({ [step]: result, [step + 'Code']: code });
  }
  try {
    show('正在核对', '查询北京时间、当月记录和会员状态。');
    const date = serverDate(await call('校准日期', 'getServerNow'));
    if (date && date !== m.date) throw new CheckError('服务器日期与本机北京时间不同，请校准系统时间');
    await records();
    await detail();
    if (mutating && !m.blocked) {
      if (m.claim === 'none') {
        await send('claim');
        // Capture the actual baseline for the second step, after the base reward.
        await records();
        await detail();
      }
      // An existing SVIP may be yesterday's benefit. Only today's ledger controls
      // participation. The host decides eligibility and the expiry confirms renewal.
      if (io.upgrade && hasClaim(m) && m.upgrade === 'none') {
        await send('upgrade');
        await detail();
      }
    }
    if (out.writes.length && io.refresh) {
      guard();
      try {
        await io.refresh();
      } catch {
        /* host refresh is optional */
      }
      guard();
    }
  } catch (e) {
    guard();
    if (e === STALE) throw e;
    out.warning = e instanceof CheckError ? e.message : '操作未完成，请检查网络或插件存储';
    if (e.stop) {
      try {
        await commit({ blocked: e.code === '20018' || e.message.includes('登录') ? 'login' : 'verify' });
      } catch {
        guard();
      }
    }
  }
  guard();
  return out;
}

export async function activate(ctx) {
  const { reactive, watch } = ctx.vue;
  const s = reactive({
    day: chinaDay(),
    auto: true,
    upgrade: true,
    ready: false,
    busy: false,
    online: false,
    writable: false,
    mark: readDay(null, chinaDay()),
    days: null,
    snapshot: { music: null, concept: null },
    history: [],
    title: '正在读取设置',
    body: '',
    tone: 'idle',
    clock: '',
    next: '',
    prefsError: false,
  });
  const identity = () => {
    const u = ctx.pinia?.state?.value?.user;
    const id = u?.info?.userid ?? u?.info?.userId;
    return u?.isLoggedIn && /^[1-9]\d*$/.test(String(id))
      ? String(id) + '/' + (u.accountRevision ?? 0)
      : '';
  };
  let epoch = 0,
    disposed = false,
    key = '',
    mark,
    active = null;
  let autoTimer, syncTimer, interval, stopWatch;
  let queue = Promise.resolve();
  const cancel = () => {
    clearTimeout(autoTimer);
    clearTimeout(syncTimer);
    autoTimer = syncTimer = null;
    s.next = '';
  };
  const status = (title, body = '', tone = 'idle') => Object.assign(s, { title, body, tone });
  const log = (text) => {
    s.clock = timeNow();
    s.history = [{ time: s.clock, text }, ...s.history].slice(0, 10);
  };
  const notify = (kind, msg) => {
    try {
      ctx.toast?.[kind]?.('每日签到 · ' + msg, 4500);
    } catch {}
  };
  const save = (name, value) => {
    const pending = queue.then(async () => {
      if (!name || !ctx.storage?.set) throw new Error('storage');
      const result = await ctx.storage.set(name, value);
      if (result === false || result?.ok === false) throw new Error('storage');
    });
    queue = pending.catch(() => {});
    return pending;
  };
  const isLive = (ticket, id, date) =>
    !disposed && ticket === epoch && identity() === id && chinaDay() === date;
  const waitFor = (mode, ms) => {
    const ticket = epoch;
    return setTimeout(() => {
      if (ticket !== epoch || disposed || !s.ready || !s.online) return;
      if (mode === 'auto' && !s.auto) return;
      if (active || ctx.pinia?.state?.value?.user?.isFetchingUserInfo) {
        if (mode === 'auto') autoTimer = waitFor('auto', 5000);
        else syncTimer = waitFor('sync', 5000);
        return;
      }
      void run(mode);
    }, ms);
  };
  function schedule() {
    cancel();
    if (disposed || !s.ready || !s.online || !s.auto || !s.writable || !mark) return;
    if (needsAction(mark, s.upgrade)) {
      s.next = '稍后自动检查';
      autoTimer = waitFor('auto', 12000);
    } else if (!mark.blocked) s.next = '下次检查 · 明日零点后';
  }
  async function load() {
    const ticket = ++epoch,
      id = identity(),
      date = chinaDay();
    cancel();
    key = '';
    mark = readDay(null, date);
    Object.assign(s, {
      day: date,
      online: !!id,
      ready: false,
      busy: false,
      writable: false,
      mark: { ...mark },
      days: null,
      snapshot: { music: null, concept: null },
      history: [],
      clock: '',
    });
    if (!id) {
      status('等待登录', '请在 EchoMusic 中登录酷狗概念版账号。');
      s.ready = true;
      return;
    }
    status('正在读取今天的记录');
    const info = ctx.pinia.state.value.user?.info;
    s.snapshot = products(info?.extendsInfo?.vip ?? info?.vip);
    try {
      const name = await dailyKey(id.split('/')[0]);
      await queue;
      if (!isLive(ticket, id, date)) return;
      const old = await ctx.storage.get(name);
      if (!isLive(ticket, id, date)) return;
      if (old?.date && validDay(old.date) && old.date > date) throw new Error('clock rollback');
      key = name;
      mark = readDay(old, date);
      s.mark = { ...mark };
      s.writable = true;
      if (mark.claim === 'none' && !mark.blocked)
        status('等待签到', s.auto ? '稍后会先核对今天的记录。' : '自动领取已关闭，可手动操作。');
      else status(...summary(mark, s.snapshot, s.upgrade));
    } catch {
      if (!isLive(ticket, id, date)) return;
      status('自动任务已暂停', '请检查本地存储和系统日期。仍可只读查询。', 'warn');
    }
    s.ready = true;
    schedule();
    if (
      !autoTimer &&
      s.auto &&
      !mark.blocked &&
      s.writable &&
      (mark.claim === 'accepted' ||
        mark.upgrade === 'accepted' ||
        mark.claim === 'unknown' ||
        mark.upgrade === 'unknown')
    ) {
      s.next = '稍后只读核对';
      syncTimer = waitFor('sync', 12000);
    }
  }
  async function run(mode) {
    const writing = mode === 'auto' || mode === 'manual';
    if (disposed || !s.ready || !s.online || s.busy || active || (!key && writing)) return;
    if (s.day !== chinaDay()) {
      await load();
      return;
    }
    if (writing && (!s.writable || mark.blocked || (mode === 'auto' && !s.auto))) return;
    const id = identity(),
      date = s.day,
      ticket = epoch,
      current = mark,
      storageKey = key;
    if (!id) return;
    const guard = () => {
      if (!isLive(ticket, id, date)) throw STALE;
    };
    const autoPending = autoTimer != null;
    active = ticket;
    cancel();
    s.busy = true;
    try {
      const out = await checkDay(
        {
          api: ctx.kugou.user,
          mark: current,
          upgrade: s.upgrade,
          guard,
          show: (title, body) => {
            guard();
            status(title, body, 'busy');
          },
          save: async (value) => {
            guard();
            if (!storageKey || !s.writable) {
              if (writing) throw new CheckError('防重复记录不可用，已停止提交');
              return;
            }
            try {
              await save(storageKey, value);
            } catch {
              guard();
              s.writable = false;
              throw new CheckError('本地记录写入失败，已停止后续提交');
            }
          },
          // Optional Pinia bridge in EchoMusic 2.3.2 and 2.3.3. Never mutate the store.
          refresh: () => ctx.pinia?._s?.get?.('user')?.fetchUserInfo?.(),
        },
        mode,
      );
      guard();
      s.mark = { ...current };
      if (out.days) s.days = out.days;
      if (out.snapshot.music || out.snapshot.concept) s.snapshot = out.snapshot;
      const [title, detail, tone] = summary(current, s.snapshot, s.upgrade);
      if (out.warning) {
        status(
          confirmedClaim(current) ? '已领 · 核对未完成' : writing ? '签到未确认' : '查询未完成',
          out.warning,
          'warn',
        );
      } else if (!writing && !hasClaim(current) && current.claim === 'none' && !current.blocked) {
        status('今日未领', '当月记录中暂无今天的签到。');
      } else status(title, detail, tone);
      const source = { auto: '自动', manual: '手动', query: '查询', sync: '复核' }[mode];
      const notes = [];
      if (out.writes.includes('claim')) notes.push('领取已提交');
      else if (writing && out.recordSeen) notes.push('今天已领，跳过领取');
      if (out.writes.includes('upgrade')) notes.push('升级已提交');
      const result =
        out.warning ||
        (current.upgrade === 'already' ? '无需重复升级 (' + current.upgradeCode + ')' : s.title);
      log(source + ' · ' + [...notes, result].join('，'));
      if (
        (writing && (out.writes.length || mode === 'manual')) ||
        out.warning ||
        (mode === 'sync' && changeOf(current.conceptBefore, s.snapshot.concept))
      ) {
        notify(
          s.tone === 'warn' ? 'warning' : s.tone === 'ok' ? 'success' : 'info',
          out.warning || s.title,
        );
      }
      const pending =
        current.claim === 'accepted' ||
        (current.upgrade === 'accepted' && !changeOf(current.conceptBefore, s.snapshot.concept));
      if (!out.warning && writing && out.writes.length && pending) {
        s.next = '稍后只读核对';
        syncTimer = waitFor('sync', 25000);
      } else if (
        mode === 'query' &&
        autoPending &&
        !out.warning &&
        s.auto &&
        !current.blocked &&
        needsAction(current, s.upgrade)
      ) {
        schedule();
      } else if (!out.warning && s.auto && !current.blocked) s.next = '下次检查 · 明日零点后';
    } catch (err) {
      if (err !== STALE && isLive(ticket, id, date))
        status('本次操作已停止', '请检查插件权限和客户端版本。', 'warn');
    } finally {
      if (active === ticket) active = null;
      if (!disposed && epoch === ticket) {
        s.busy = false;
        s.mark = { ...current };
        if (s.day !== chinaDay()) void load();
      }
    }
  }
  function change(name) {
    if (disposed || !s.ready || s.busy) return;
    s[name] = !s[name];
    const prefs = { auto: s.auto, upgrade: s.upgrade };
    void save(PREFS, prefs).then(
      () => {
        s.prefsError = false;
      },
      () => {
        s.prefsError = true;
      },
    );
    if (s.online && s.writable && mark) {
      if (mark.claim !== 'none') status(...summary(mark, s.snapshot, s.upgrade));
      else if (s.title === '等待签到')
        s.body = s.auto ? '稍后会先核对今天的记录。' : '自动领取已关闭，可手动操作。';
      schedule();
    }
  }
  ctx.dispose(() => {
    disposed = true;
    ++epoch;
    cancel();
    clearInterval(interval);
    stopWatch?.();
  });
  try {
    const prefs = await ctx.storage.get(PREFS);
    if (object(prefs)) {
      s.auto = prefs.auto !== false;
      s.upgrade = prefs.upgrade !== false;
    }
  } catch {
    s.auto = false;
    s.upgrade = false;
    s.prefsError = true;
  }
  if (disposed) return;
  const controls = await loadControls(ctx.ui.components);
  if (disposed) return;
  ctx.ui.settings.define({
    id: 'default',
    title: '每日签到助手',
    description: '酷狗概念版 · 当前登录账号 · 北京时间',
    component: panel(ctx.vue, s, run, change, controls),
  });
  stopWatch = watch(
    identity,
    () => {
      void load();
    },
    { flush: 'sync' },
  );
  interval = setInterval(() => {
    if (!disposed && chinaDay() !== s.day) void load();
  }, 30000);
  await load();
}

// EchoMusic exposes asynchronous loaders for its own controls. A missing optional
// control must not prevent the settings panel from opening on another host build.
async function loadControls(loaders) {
  const entries = await Promise.all(
    ['Button', 'Switch', 'Tag'].map(async (name) => {
      try {
        const component = await loaders?.[name]?.();
        return [name, component?.default ?? component];
      } catch {
        return [name, null];
      }
    }),
  );
  return Object.fromEntries(entries);
}

function panel(vue, s, run, change, { Button, Switch, Tag }) {
  const h = vue.h;
  const box = (names, children) =>
    h(
      'div',
      {
        class: names
          .split(' ')
          .map((name) => 'dv-' + name)
          .join(' '),
      },
      children,
    );
  const glyphs = {
    ok: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0 M7.5 12l3 3 6-6',
    warn: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0 M12 7v6m0 4h.01',
    idle: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0 M12 6v6l4 2',
    busy: 'M21 12a9 9 0 1 1-9-9',
    calendar:
      'M6 5h12q3 0 3 3v10q0 3-3 3H6q-3 0-3-3V8q0-3 3-3Zm1-3v5m10-5v5M3 10h18m-13 5 2.5 2.5L16 13',
    history: 'M3 5v5h5 M3.5 10a9 9 0 1 1 1 7M12 7v5l3 2',
    down: 'M6 9l6 6 6-6',
  };
  function icon(name) {
    return h(
      'svg',
      {
        'aria-hidden': 'true',
        class: 'dv-icon dv-icon-' + name,
        viewBox: '0 0 24 24',
        width: 16,
        height: 16,
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 1.8,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      },
      [h('path', { d: glyphs[name] ?? glyphs.idle })],
    );
  }
  function row(title, note, key) {
    const attrs = { 'aria-label': title, disabled: s.busy || !s.ready };
    const toggle = Switch
      ? h(Switch, {
          ...attrs,
          modelValue: s[key],
          size: 'md',
          'onUpdate:modelValue': (value) => {
            if (value !== s[key]) change(key);
          },
        })
      : h(
          'button',
          {
            ...attrs,
            type: 'button',
            role: 'switch',
            'aria-checked': String(s[key]),
            class: 'dv-fallback-switch',
            onClick: () => change(key),
          },
          [h('span')],
        );
    return box('row', [box('copy', [h('h3', title), h('p', note)]), toggle]);
  }
  function button(label, variant, disabled, onClick) {
    const props = { type: 'button', disabled, onClick };
    return Button
      ? h(Button, { ...props, size: 'default', variant }, { default: () => label })
      : h('button', { ...props, class: 'dv-fallback-button', 'data-variant': variant }, label);
  }
  function actions() {
    const disabled = !s.ready || s.busy || !s.online;
    const actionable = needsAction(s.mark, s.upgrade) && s.writable;
    let label = hasClaim(s.mark) ? '尝试升级' : '立即领取';
    if (s.busy) label = '处理中…';
    else if (!s.online) label = '等待登录';
    else if (!s.writable || s.mark.blocked) label = '已暂停';
    else if (!actionable) label = '今天已处理';
    return box('actions', [
      button(label, 'primary', disabled || !actionable, () => run('manual')),
      button('刷新状态', 'secondary', disabled, () => run('query')),
    ]);
  }
  function tag(label, tone) {
    const props =
      tone === 'warn'
        ? { color: 'var(--state-warning, #f59e0b)' }
        : { tone: tone === 'ok' ? 'accent' : 'muted' };
    return Tag
      ? h(Tag, { ...props, size: 'sm' }, { default: () => label })
      : h('span', { class: 'dv-fallback-tag', 'data-tone': tone }, label);
  }
  function entitlement(kind, title) {
    const before = s.mark[kind + 'Before'],
      after = s.snapshot[kind];
    const evidence = changeOf(before, after);
    const step = stepLabel(s.mark, kind, after);
    const base = kind === 'music';
    const label =
      step || (!s.online ? '未登录' : !base && !s.upgrade ? '已关闭' : base ? '待领取' : '待升级');
    const delta = before?.end && after?.end && after.end > before.end;
    const showSeconds = delta && shortTime(before.end) === shortTime(after.end);
    const display = (ms) => (showSeconds ? chinaISO(ms).slice(0, 19).replace('T', ' ') : shortTime(ms));
    let period = !after ? '暂无到期信息' : after.active ? '当前有效' : '未生效';
    if (after?.end) period = display(after.end) + (after.active ? ' 到期' : ' 已到期');
    const tone =
      evidence || (base && confirmedClaim(s.mark))
        ? 'ok'
        : step && step !== '提交中' && (base || s.mark.upgrade !== 'already')
          ? 'warn'
          : 'off';
    return box('row product', [
      box('product-name', [h('h3', title), tag(label, tone)]),
      box('expiry', [h('span', period), delta ? h('p', '原到期 ' + display(before.end)) : null]),
    ]);
  }
  function disclosure(key, title, meta, content) {
    return h('details', { class: 'dv-detail', key }, [
      h('summary', [icon(key), h('strong', title), h('span', meta), icon('down')]),
      content,
    ]);
  }
  function calendar() {
    if (!s.days) return null;
    const month = s.day.slice(0, 7);
    const start = new Date(month + '-01T00:00:00Z');
    const length = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
    const cells = Array.from('一二三四五六日', (c) => h('span', { class: 'dv-week' }, c));
    for (let i = 0; i < (start.getUTCDay() + 6) % 7; i++) cells.push(h('span'));
    for (let i = 1; i <= length; i++) {
      const d = month + '-' + pad(i),
        done = s.days.includes(d);
      const label = d + (done ? ' 已领取' : d > s.day ? ' 尚未到达' : ' 未查到领取记录');
      cells.push(
        h(
          'span',
          {
            class: [done ? 'dv-hit' : '', d === s.day ? 'dv-today' : '', d > s.day ? 'dv-next' : ''],
            'aria-label': label,
            title: label,
          },
          String(i),
        ),
      );
    }

    return disclosure(
      'calendar',
      Number(month.slice(5)) + ' 月领取记录',
      '已领 ' + s.days.length + ' 天',
      box('calendar', cells),
    );
  }
  function autoNote() {
    if (s.auto && s.next === '下次检查 · 明日零点后') return '登录和跨日时检查，下次检查在明日零点后。';
    if (s.auto && s.next === '稍后自动检查') return '稍后自动检查，今天已领过的权益会跳过。';
    return '启动、登录和跨日时检查，今天已领则跳过。';
  }
  function records() {
    if (!s.days && !s.history.length) return null;
    return box('group records', [
      calendar(),
      s.history.length
        ? disclosure(
            'history',
            '本次运行记录',
            '最近更新 ' + s.clock,
            h(
              'ol',
              s.history.map((item) => h('li', [h('time', item.time), h('span', item.text)])),
            ),
          )
        : null,
    ]);
  }
  return {
    name: 'DailyVipCheckinSettings',
    inheritAttrs: false,
    setup() {
      return () =>
        h('div', { class: 'daily-vip-root' }, [
          h('section', { class: 'dv-overview', 'data-tone': s.tone }, [
            h('div', { class: 'dv-copy', 'aria-live': 'polite', 'aria-atomic': 'true' }, [
              box('status', [icon(s.tone), h('strong', s.title), h('time', { datetime: s.day }, s.day)]),
              h('p', s.body || '请稍候…'),
            ]),
            actions(),
          ]),
          s.prefsError
            ? h('p', { class: 'dv-notice', role: 'alert' }, '无法保存或读取开关设置，请检查本地存储。')
            : null,
          box('group memberships', [
            entitlement('music', '畅听会员'),
            entitlement('concept', '概念会员'),
          ]),
          box('group preferences', [
            row('自动领取', autoNote(), 'auto'),
            row('尝试升级概念会员', '会员未到期也按日检查，每天最多尝试一次。', 'upgrade'),
          ]),
          records(),
          h(
            'p',
            { class: 'dv-note' },
            s.next === '稍后只读核对'
              ? '稍后会自动核对到账情况。也可以点击“刷新状态”，不会重复提交。'
              : '“刷新状态”仅查询权益。需要验证时，请按客户端提示操作或到手机端签到。',
          ),
        ]);
    },
  };
}
