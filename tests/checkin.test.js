// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  changeOf,
  checkDay,
  chinaDay,
  datesOfMonth,
  needsAction,
  parseTime,
  products,
  readDay,
  summary,
} from '../plugin/index.js';

const day = '2098-12-15';
const tomorrow = '2098-12-16 16:57:00';
const extended = '2098-12-17 16:57:00';
const fresh = () => readDay(null, day);
const ok = (data = {}) => ({ status: 1, data });
const product = (product_type, vip_end_time) => ({ product_type, is_vip: 1, vip_end_time });
const detail = (music = tomorrow, concept = tomorrow) =>
  ok({
    busi_vip: [
      ...(music ? [product('tvip', music)] : []),
      ...(concept ? [product('svip', concept)] : []),
    ],
  });
function fake(opts = {}) {
  const calls = [],
    actions = [],
    disk = [];
  let received = opts.received ?? false;
  let upgraded = false;
  let session = 1;
  const io = {
    api: {
      async getServerNow() {
        calls.push('time');
        return ok({ now: parseTime(day + ' 12:10:00') / 1000 });
      },
      async getVipMonthRecord() {
        calls.push('month');
        return ok({ list: received ? [{ day }] : [] });
      },
      async getUserVipDetail() {
        calls.push('detail');
        return detail(received ? extended : tomorrow, upgraded ? extended : tomorrow);
      },
      async claimDayVip(date) {
        assert.equal(date, day);
        actions.push('claim');
        assert.equal(disk.at(-1).claim, 'sending');
        received = true;
        return ok();
      },
      async upgradeDayVip() {
        actions.push('upgrade');
        assert.equal(disk.at(-1).upgrade, 'sending');
        upgraded = true;
        return ok();
      },
      ...opts.api,
    },
    mark: opts.mark || fresh(),
    upgrade: opts.upgrade ?? true,
    show() {},
    save: opts.save || (async (value) => disk.push(structuredClone(value))),
    guard() {
      if (session !== 1) throw new Error('stale');
    },
    async refresh() {
      calls.push('refresh');
    },
  };
  return {
    io,
    calls,
    actions,
    disk,
    changeUser: () => session++,
    run: (mode = 'auto') => checkDay(io, mode),
  };
}
test('unexpired concept VIP still gets today’s upgrade; only a later expiry confirms it', async () => {
  const f = fake();
  const out = await f.run();
  assert.equal(out.warning, '');
  assert.deepEqual(f.actions, ['claim', 'upgrade']);
  assert.equal(f.io.mark.claim, 'record');
  assert.equal(f.io.mark.upgrade, 'accepted');
  assert.equal(f.io.mark.conceptBefore.end, parseTime(tomorrow));
  assert.equal(changeOf(f.io.mark.conceptBefore, out.snapshot.concept), '已延长');
  assert.equal(summary(f.io.mark, out.snapshot, true)[0], '概念会员已延长');
  assert.equal(f.calls.at(-1), 'refresh');
});
test('mobile claim is independent: only upgrade today', async () => {
  const f = fake({ received: true });
  await f.run();
  assert.deepEqual(f.actions, ['upgrade']);
});
test('the same account and day cannot replay on manual action or reload', async () => {
  const f = fake();
  await f.run();
  await f.run('manual');
  assert.deepEqual(f.actions, ['claim', 'upgrade']);
  const next = fake({ received: true, mark: readDay(f.disk.at(-1), day) });
  assert.equal(needsAction(next.io.mark, true), false);
  await next.run();
  assert.deepEqual(next.actions, []);
});
test('the next China date has a fresh upgrade allowance', async () => {
  const f = fake();
  await f.run();
  const m = readDay(f.disk.at(-1), '2098-12-16');
  assert.equal(m.claim, 'none');
  assert.equal(m.upgrade, 'none');
  assert(needsAction(m, true));
});
test('upgrade disabled; later opt-in does not claim twice', async () => {
  const f = fake({ upgrade: false });
  await f.run();
  assert.deepEqual(f.actions, ['claim']);
  assert.equal(needsAction(f.io.mark, false), false);
  f.io.upgrade = true;
  assert(needsAction(f.io.mark, true));
  await f.run('manual');
  assert.deepEqual(f.actions, ['claim', 'upgrade']);
});
test('no expiry growth is not a successful renewal; delayed read-only sync can prove growth', async () => {
  const f = fake({ received: true, api: { getUserVipDetail: async () => detail() } });
  const out = await f.run();
  assert.equal(summary(f.io.mark, out.snapshot, true)[0], '续期待核对');
  f.io.api.getUserVipDetail = async () => detail(extended, extended);
  const synced = await f.run('sync');
  assert.equal(summary(f.io.mark, synced.snapshot, true)[0], '概念会员已延长');
  assert.deepEqual(f.actions, ['upgrade']);
});
test('claim changes concept expiry first: this is not proof of a subsequent upgrade', async () => {
  let n = 0;
  const f = fake({
    api: { getUserVipDetail: async () => (n++ ? detail(extended, extended) : detail()) },
  });
  const result = await f.run();
  assert.equal(summary(f.io.mark, result.snapshot, true)[0], '续期待核对');
});
test('131001 returned or thrown on claim still permits one independent upgrade', async () => {
  for (const thrown of [false, true]) {
    const f = fake({
      api: {
        async claimDayVip() {
          const body = { status: 0, error_code: '131001' };
          if (thrown) throw { response: { status: 502, body } };
          return body;
        },
      },
    });
    const out = await f.run();
    assert.equal(f.io.mark.claim, 'already');
    assert.equal(f.io.mark.claimCode, '131001');
    assert.deepEqual(out.writes, ['claim', 'upgrade']);
    await f.run();
    assert.deepEqual(f.actions, ['upgrade']);
  }
});
test('297002 is terminal for the day and is not evidence of added time', async () => {
  const f = fake({
    received: true,
    api: {
      async upgradeDayVip() {
        throw { response: { body: { errcode: 297002 } } };
      },
    },
  });
  const out = await f.run();
  assert.equal(f.io.mark.upgrade, 'already');
  assert.equal(f.io.mark.upgradeCode, '297002');
  assert.match(summary(f.io.mark, out.snapshot, true)[1], /未确认新增时长/);
  assert.deepEqual((await f.run('manual')).writes, []);
});
test('an upgrade error never erases a confirmed base reward', async () => {
  const f = fake({ api: { upgradeDayVip: async () => ({ status: 0, err_code: 4601 }) } });
  const out = await f.run();
  assert.equal(f.io.mark.claim, 'record');
  assert.equal(f.io.mark.upgrade, 'failed');
  assert.match(out.warning, /4601/);
  assert.deepEqual((await f.run()).writes, []);
});
test('no retry on verification or authentication errors; no server strings in results', async () => {
  for (const code of [20028, 20018]) {
    const f = fake({
      api: {
        async claimDayVip() {
          throw { response: { status: 502, body: { error_code: code, message: 'PRIVATE_TOKEN' } } };
        },
      },
    });
    const out = await f.run();
    assert.equal(f.io.mark.blocked, code === 20028 ? 'verify' : 'login');
    assert.match(out.warning, new RegExp(String(code)));
    assert(!JSON.stringify([out, f.disk]).includes('PRIVATE_TOKEN'));
    assert.deepEqual(out.writes, ['claim']);
    assert.deepEqual((await f.run()).writes, []);
  }
});
test('verification on a query prevents a later scheduled submission', async () => {
  const f = fake({ api: { getVipMonthRecord: async () => ({ status: 0, error_code: 20028 }) } });
  await f.run('query');
  assert.equal(needsAction(f.io.mark, true), false);
  assert.deepEqual(f.actions, []);
});
test('a transport timeout cannot silently trigger another claim', async () => {
  const f = fake({
    api: {
      async claimDayVip() {
        throw Error('network unreachable');
      },
    },
  });
  const out = await f.run();
  assert.equal(f.io.mark.claim, 'unknown');
  assert.deepEqual(out.writes, ['claim']);
  assert.deepEqual((await f.run('manual')).writes, []);
});
test('a crash after reservation does not replay the reserved write', () => {
  assert.equal(readDay({ ...fresh(), claim: 'sending' }, day).claim, 'unknown');
  const m = readDay({ ...fresh(), claim: 'record', upgrade: 'sending' }, day);
  assert(!needsAction(m, true));
});
test('missing monthly records or malformed dates never cause a write', async () => {
  for (const p of [ok({}), ok({ list: [{ day: '2098-02-30' }] }), ok({ list: [{ day: 'bad' }] })]) {
    const f = fake({ api: { getVipMonthRecord: async () => p } });
    const out = await f.run();
    assert(out.warning);
    assert.deepEqual(f.actions, []);
  }
});
test('accepted claim with delayed monthly record is not submitted twice', async () => {
  const f = fake({ api: { getVipMonthRecord: async () => ok({ list: [] }) } });
  const out = await f.run();
  assert.equal(f.io.mark.claim, 'accepted');
  assert.equal(summary(f.io.mark, out.snapshot, true)[0], '领取待核对');
  await f.run('manual');
  assert.deepEqual(f.actions, ['claim', 'upgrade']);
});
test('read-only modes never submit either step or request a host profile refresh', async () => {
  for (const received of [false, true]) {
    const f = fake({ received });
    await f.run('query');
    await f.run('sync');
    assert.deepEqual(f.actions, []);
    assert(!f.calls.includes('refresh'));
  }
});
test('a storage failure blocks writes', async () => {
  const f = fake({
    save: async () => {
      throw Error('disk unavailable');
    },
  });
  const result = await f.run();
  assert(result.warning);
  assert.deepEqual(f.actions, []);
});
test('account change while waiting for a response stops the second step', async () => {
  const f = fake({
    api: {
      async claimDayVip() {
        f.changeUser();
        return ok();
      },
    },
  });
  await assert.rejects(f.run(), /stale/);
  assert(!f.actions.includes('upgrade'));
});
test('account switch during reservation stops submission', async () => {
  const f = fake({ save: async () => f.changeUser() });
  await assert.rejects(f.run(), /stale/);
  assert.deepEqual(f.actions, []);
});
test('mismatched server and device calendars stop submission', async () => {
  const f = fake({ api: { getServerNow: async () => ok({ timestamp: parseTime('2098-12-14') }) } });
  assert.match((await f.run()).warning, /日期/);
  assert.deepEqual(f.actions, []);
});
test('v0.1.0 migration preserves writes without mistaking checked for upgraded', () => {
  assert.equal(readDay({ date: day, checked: true, received: true }, day).upgrade, 'none');
  assert.equal(readDay({ date: day, attempted: true }, day).claim, 'unknown');
  assert.equal(readDay({ date: day, received: true, upgradeTried: true }, day).upgrade, 'unknown');
  assert.equal(readDay({ date: day, upgraded: true }, day).upgrade, 'accepted');
});
test('Beijing month boundary, seconds, milliseconds, ISO offset and invalid dates', () => {
  const t = Date.parse('2026-12-31T16:00:00Z');
  assert.equal(chinaDay(t - 1), '2026-12-31');
  assert.equal(chinaDay(t), '2027-01-01');
  for (const value of [
    t,
    t / 1000,
    '2027-01-01 00:00:00',
    '2026-12-31T16:00:00Z',
    '2027-01-01T00:00:00+08:00',
  ])
    assert.equal(parseTime(value), t);
  assert.equal(parseTime('2026-02-29'), 0);
  assert.equal(parseTime('never'), 0);
});
test('monthly list excludes future days and duplicates', () => {
  const entries = [1, '2', '2098-12-02', '20981203', '2098/12/04', 16, '2098-11-28'];
  assert.deepEqual(
    datesOfMonth(ok({ list: entries }), day),
    [1, 2, 3, 4].map((d) => '2098-12-0' + d),
  );
});
test('absence of evidence, stale is_vip and one expired product', () => {
  const snapshot = products({ busi_vip: [product('svip', '2020-01-01 09:00:00')] });
  assert(!snapshot.concept.active);
  assert.equal(changeOf(null, { active: true, end: 12345 }), '');
  assert.equal(changeOf({ active: false, end: 0 }, { active: true, end: 0 }), '已生效');
  assert.equal(changeOf({ active: true, end: 0 }, { active: true, end: 12345 }), '');
});
test('manifest stays local and source contains no external request client', async () => {
  const manifest = JSON.parse(
    await readFile(new URL('../plugin/manifest.json', import.meta.url), 'utf8'),
  );
  assert.deepEqual(manifest.capabilities, { kugouApi: true });
  const source = await readFile(new URL('../plugin/index.js', import.meta.url), 'utf8');
  assert.doesNotMatch(
    source,
    /ctx\.net|\.token\b|document\.cookie|\bfetch\(|XMLHttpRequest|WebSocket|localStorage|eval\(/,
  );
});

test('a nested verification error takes precedence over a success envelope', async () => {
  const f = fake({ api: { claimDayVip: async () => ok({ error_code: 20028 }) } });
  const out = await f.run();
  assert.equal(f.io.mark.blocked, 'verify');
  assert.deepEqual(out.writes, ['claim']);
  assert.deepEqual((await f.run('manual')).writes, []);
});
