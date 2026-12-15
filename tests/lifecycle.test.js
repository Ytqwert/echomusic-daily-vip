// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { activate, chinaDay } from '../plugin/index.js';

async function until(predicate) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await wait(5);
  }
  assert.fail('Expected a plugin state transition');
}

// Real plugin, isolated in-memory host. The clock only advances when a test asks.
async function fixture(t, { id = 101, prefs, api = {}, components } = {}) {
  let now = Date.parse('2027-01-31T15:58:15Z');
  t.mock.method(Date, 'now', () => now);
  const timers = new Map();
  let n = 0;
  for (const kind of ['Timeout', 'Interval']) {
    t.mock.method(globalThis, 'set' + kind, (callback, ms) => {
      timers.set(++n, { callback, ms, once: kind === 'Timeout' });
      return n;
    });
    t.mock.method(globalThis, 'clear' + kind, (key) => timers.delete(key));
  }
  const fire = (ms) => {
    for (const [key, timer] of [...timers])
      if (timer.ms === ms && timers.has(key)) {
        if (timer.once) timers.delete(key);
        timer.callback();
      }
  };
  const account = (userid) => ({ isLoggedIn: !!userid, accountRevision: 1, info: { userid } });
  const state = { value: { user: account(id) } };
  const storage = new Map([['preferences-v1', prefs]]);
  const records = new Set();
  const calls = [],
    writes = [],
    messages = [];
  let s, watch, dispose, render;
  const recordKey = () => state.value.user.info.userid + '-' + chinaDay();
  const reply = (data = {}) => ({ status: 1, data });
  const user = {
    async getServerNow() {
      calls.push('time');
      return reply({ now });
    },
    async getVipMonthRecord() {
      calls.push('month');
      return reply({ list: records.has(recordKey()) ? [chinaDay()] : [] });
    },
    async getUserVipDetail() {
      calls.push('detail');
      return reply({
        busi_vip: [{ is_vip: 1, product_type: 'svip', vip_end_time: '2027-02-02 08:30:00' }],
      });
    },
    async claimDayVip(day) {
      writes.push('claim ' + day);
      records.add(recordKey());
      return reply();
    },
    async upgradeDayVip() {
      writes.push('upgrade ' + chinaDay());
      return reply();
    },
    ...api,
  };
  await activate({
    vue: {
      reactive(value) {
        s = value;
        return value;
      },
      watch(_getter, callback) {
        watch = callback;
        return () => {
          watch = null;
        };
      },
      h: (type, props, children) => ({ type, props, children }),
    },
    pinia: { state },
    kugou: { user },
    storage: {
      get: async (key) => structuredClone(storage.get(key)),
      set: async (key, value) => {
        storage.set(key, structuredClone(value));
        return true;
      },
    },
    ui: {
      components,
      settings: {
        define: ({ component }) => {
          render = component.setup();
        },
      },
    },
    dispose: (callback) => {
      dispose = callback;
    },
    toast: Object.fromEntries(
      ['success', 'warning', 'info'].map((kind) => [kind, (msg) => messages.push(msg)]),
    ),
  });
  const stop = () => {
    dispose();
    assert.equal(watch, null);
    assert.equal(timers.size, 0);
  };
  t.after(stop);
  const login = async (next) => {
    state.value.user = account(next);
    watch();
    await until(() => s.ready);
  };
  const search = (v, label) => {
    if (v?.type === 'button' && (v.children === label || v.props['aria-label'] === label)) return v;
    if (Array.isArray(v?.children)) return v.children.map((child) => search(child, label)).find(Boolean);
  };
  const click = (label) => {
    const btn = search(render(), label);
    assert(btn, label);
    assert.equal(btn.props.disabled, false);
    return btn.props.onClick();
  };
  return {
    s,
    render,
    fire,
    writes,
    calls,
    messages,
    storage,
    login,
    stop,
    click,
    async nextMonth() {
      now += 120000;
      fire(30000);
      await until(() => s.ready);
    },
    async auto() {
      fire(12000);
      await until(() => !s.busy);
    },
  };
}

test('an unexpired membership can upgrade again across Beijing midnight and a month boundary', async (t) => {
  const f = await fixture(t);
  await f.auto();
  assert.equal(f.s.title, '续期待核对');
  await f.nextMonth();
  assert.equal(f.s.day, '2027-02-01');
  await f.auto();
  assert.deepEqual(f.writes, [
    'claim 2027-01-31',
    'upgrade 2027-01-31',
    'claim 2027-02-01',
    'upgrade 2027-02-01',
  ]);
});

test('logged out, changing accounts and returning to the first user preserve separate ledgers', async (t) => {
  const f = await fixture(t, { id: 0 });
  await f.auto();
  assert.equal(f.calls.length, 0);
  await f.login(101);
  await f.auto();
  await f.login(0);
  assert.equal(f.s.history.length, 0);
  assert.equal(f.s.snapshot.concept, null);
  await f.login(202);
  await f.auto();
  await f.login(101);
  await f.auto();
  assert.equal(f.writes.length, 4);
  const ids = [...f.storage.keys()].filter((key) => key.startsWith('day-'));
  assert.equal(ids.length, 2);
  assert(ids.every((key) => /^day-[a-f0-9]{24}$/.test(key)));
});
test('turning auto off cancels the pending timer, and a later upgrade never repeats the base claim', async (t) => {
  const f = await fixture(t);
  f.click('自动领取');
  f.click('尝试升级概念会员');
  await f.auto();
  assert.deepEqual(f.calls, []);
  await f.click('刷新状态');
  assert.deepEqual(f.writes, []);
  await f.click('立即领取');
  assert.equal(f.writes.length, 1);
  f.click('尝试升级概念会员');
  await f.click('尝试升级');
  assert.deepEqual(f.writes, ['claim 2027-01-31', 'upgrade 2027-01-31']);
  assert.deepEqual(f.storage.get('preferences-v1'), { auto: false, upgrade: true });
});
test('a delayed update is checked once, with no second upgrade request', async (t) => {
  const f = await fixture(t);
  await f.auto();
  const n = f.calls.length;
  f.fire(25000);
  await until(() => !f.s.busy);
  assert.equal(f.calls.length, n + 3);
  f.fire(25000);
  assert.equal(f.calls.length, n + 3);
  assert.equal(f.writes.length, 2);
  assert.equal(f.s.title, '续期待核对');
});
test('disabling the plugin while the claim is in flight prevents follow-up actions', async (t) => {
  let release;
  const f = await fixture(t, {
    prefs: { auto: false },
    api: {
      claimDayVip: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    },
  });
  const run = f.click('立即领取');
  await until(() => release);
  f.stop();
  release({ status: 1 });
  await run;
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.messages, []);
});
test('account switch discards a delayed query even if the first account signs back in', async (t) => {
  let release;
  const f = await fixture(t, {
    prefs: { auto: false },
    api: {
      getVipMonthRecord: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    },
  });
  const run = f.click('立即领取');
  await until(() => release);
  await f.login(202);
  await f.login(101);
  release({ status: 1, data: { list: [] } });
  await run;
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.s.history, []);
});

function controlsOf(node, type) {
  if (!node || typeof node !== 'object') return [];
  const children = Array.isArray(node.children) ? node.children : [];
  return [
    ...(node.type === type ? [node] : []),
    ...children.flatMap((child) => controlsOf(child, type)),
  ];
}

test('prefer native EchoMusic controls and handle switch updates without double toggling', async (t) => {
  const Button = {},
    Switch = {},
    Tag = {};
  const f = await fixture(t, {
    components: { Button: async () => Button, Switch: async () => Switch, Tag: async () => Tag },
  });
  const tree = f.render();
  const toggles = controlsOf(tree, Switch);
  assert.equal(toggles.length, 2);
  assert.equal(toggles[0].props['aria-label'], '自动领取');
  assert.equal(toggles[0].props.modelValue, true);
  toggles[0].props['onUpdate:modelValue'](false);
  toggles[0].props['onUpdate:modelValue'](false);
  assert.equal(f.s.auto, false);
  assert.equal(controlsOf(tree, Tag).length, 2);
  const [claim, refresh] = controlsOf(tree, Button);
  assert.equal(claim.children.default(), '立即领取');
  assert.equal(refresh.children.default(), '刷新状态');
  await refresh.props.onClick();
  assert.deepEqual(f.writes, []);
  await claim.props.onClick();
  assert.equal(f.writes.length, 2);
  assert(controlsOf(f.render(), Button)[0].props.disabled);
});

test('an unavailable optional component falls back without disabling other controls', async (t) => {
  const Tag = {};
  const f = await fixture(t, {
    components: {
      Button: async () => {
        throw Error('not available');
      },
      Tag: async () => Tag,
    },
  });
  assert.equal(controlsOf(f.render(), Tag).length, 2);
  f.click('自动领取');
  await f.click('刷新状态');
  assert.equal(f.s.auto, false);
  assert.deepEqual(f.writes, []);
});
