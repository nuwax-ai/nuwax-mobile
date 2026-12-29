import { loadUtsClass } from './runtimeHarness';
import { afterEach, expect, it, vi } from 'vitest';
import { FixedListController, RowSignals, VisibleRange } from '@/uni_modules/nuwax-virtual-list/core/controller.uts';
import { DynamicListController } from '@/uni_modules/nuwax-virtual-list/core/window.uts';
import { CacheController, CachePolicy } from '@/uni_modules/nuwax-data-cache/core/cache.uts';
import { RefreshQueue } from '@/uni_modules/nuwax-data-cache/core/refresh-queue.uts';
import { MediaFrames } from '@/uni_modules/nuwax-media-view/core/media-frame.uts';
import { videoBoxHeight } from '@/uni_modules/nuwax-media-view/core/video-layout.uts';
import { ConversationRows } from '@/pages/message/components/conversation-rows.uts';
import { ImMsgAtt, ImMsgRow } from '@/pages/message/components/chat-view-model/message-types.uts';
import { pictureContentHeight } from '@/pages/message/components/chat-view-model/picture-layout.uts';
import { cardBodyHeight, textBodyHeight } from '@/pages/message/components/chat-view-model/row-layout.uts';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each([0, 1, 50, 200, 500, 1000])('定高列表 %i 行快滑、回滚、跨屏后不越界，重叠区域保留相同槽位', count => {
  for (const compact of [true, false]) {
    const list = new FixedListController(68, 760, 8);
    const max = Math.max(0, count * 68 - 760);
    let slots = new Map<number, number>();
    for (const offset of [0, 68, 550, 900, 1280, max, max - 200, max / 2, 102, 0]) {
      const range = list.range(count, offset, compact);
      const next = new Map<number, number>();
      expect(range.start).toBeGreaterThanOrEqual(0);
      expect(range.end).toBeLessThanOrEqual(count);
      expect(range.end - range.start).toBeLessThanOrEqual(32);
      const top = Math.max(0, Math.min(max, offset));
      expect(range.start * 68).toBeLessThanOrEqual(top);
      expect(range.end * 68).toBeGreaterThanOrEqual(Math.min(top + 760, count * 68));
      for (let slot = 0; slot < range.end - range.start; slot++) {
        const index = list.index(range, slot);
        expect(index).toBeGreaterThanOrEqual(range.start);
        expect(index).toBeLessThan(range.end);
        if (slots.has(index)) expect(slots.get(index)).toBe(slot);
        next.set(index, slot);
      }
      expect(next.size).toBe(range.end - range.start);
      slots = next;
    }
  }
});

it('头像只通知进出边界的行，移动后旧节点注销不影响新绑定', () => {
  const visible = new VisibleRange();
  visible.update(0, 12);
  const touched: number[] = [];
  for (let i = 0; i < 30; i++) visible.watch(i, () => touched.push(i));
  visible.update(1, 13);
  visible.update(1, 13);
  expect(touched).toEqual([0, 12]);
  const signals = new RowSignals();
  const old = vi.fn(), current = vi.fn();
  const stale = signals.bind("a", old);
  const off = signals.bind("a", current);
  stale();
  signals.publish("a");
  off();
  signals.publish("a");
  expect(old).not.toHaveBeenCalled();
  expect(current).toHaveBeenCalledTimes(1);
});

it('分页索引复用旧表，处理重复边界、同 ID 换行、置顶重排和清空', () => {
  const model = new ConversationRows();
  const rows = Array.from({ length: 500 }, (_, i) => ({ convId: String(i) }));
  const page = model.append(rows, [{ convId: '499' }, { convId: '500' }, { convId: '500' }]);
  expect(page.map(r => r.convId)).toEqual(['500']);
  rows.push(...page);
  expect(model.find(rows, '500')).toBe(page[0]);
  rows[300] = { convId: '300' };
  expect(model.find(rows, '300')).toBe(rows[300]);
  expect(model.find(rows.slice().reverse(), '500')).toBe(page[0]);
  expect(model.find([], '500')).toBeNull();
});

it('动态高度按身份回写，不重建索引，旧绑定测量和失效版本不可复用', () => {
  const list = new DynamicListController();
  list.index('a', 0, 'v1');
  list.index('b', 1, 'v1');
  list.offsets.replace([70, 120]);
  const rebuild = vi.spyOn(list.offsets, 'replace');
  expect(list.measure('b', 0, 390)).toBe(false);
  expect(list.measure('a', 0, 215)).toBe(true);
  expect(list.measure('a', 0, 215)).toBe(false);
  expect(list.offsets.at(2)).toBe(335);
  expect(list.visible('b', 0, 200)).toBe(false);
  expect(list.visible('b', 210, 200)).toBe(true);
  expect(rebuild).not.toHaveBeenCalled();
  list.index('a', 0, 'v2');
  expect(list.measured.has('a')).toBe(false);
});

it('内容变化不截断卡片，按类型和文字换行估算高度', () => {
  const card = (type: string) => Object.assign(new ImMsgRow(), { msgType: type, dataCard: { dataId: '1' } });
  expect(cardBodyHeight(card('vote'))).toBe(190);
  expect(cardBodyHeight(card('schedule'))).toBe(184);
  expect(cardBodyHeight(card('todo'))).toBe(148);
  expect(cardBodyHeight(Object.assign(new ImMsgRow(), { taskLinks: [{}, {}] }))).toBeGreaterThan(260);
  expect(textBodyHeight("中\n文", 240)).toBeGreaterThan(textBodyHeight("中文", 240));
  expect(textBodyHeight("中文".repeat(12), 160)).toBeGreaterThan(textBodyHeight("中文".repeat(12), 320));
});

it('主图、附件、视频在解码和换窗后沿用首次显示框，重进后读取真实比例', () => {
  const frames = new MediaFrames();
  const row = Object.assign(new ImMsgRow(), { msgType: 'image', imageUrl: 'asset', imageFrame: frames.lock('img', 0, 0) });
  row.imageNaturalWidth = 100;
  row.imageNaturalHeight = 400;
  expect(pictureContentHeight(row, 260)).toBe(150);
  const att = Object.assign(new ImMsgAtt(), { frame: frames.lock('att', 0, 0), width: 100, height: 400 });
  expect(pictureContentHeight(Object.assign(new ImMsgRow(), { imageAtts: [att] }), 260)).toBe(136);
  frames.lock('video', 0, 1);
  expect(videoBoxHeight(frames.lock('video', 9, 16).aspect, false)).toBe(150);
  frames.clear();
  row.imageFrame = frames.lock('img', 100, 400);
  expect(pictureContentHeight(row, 260)).toBe(450);
  expect(videoBoxHeight(frames.lock('video', 9, 16).aspect, false)).toBe(320);
});

it('静默更新限制两路并发、可见优先、滚动冻结、停稳一次合并，离屏不提交', async () => {
  vi.useFakeTimers();
  const applied: string[] = [];
  const queue = new RefreshQueue(2, () => applied.push('before'), () => applied.push('after'));
  const started: number[] = [];
  const finish: Array<() => void> = [];
  queue.pause();
  for (const key of [1, 2, 3, 4]) {
    queue.enqueue(key, () => new Promise<void>(resolve => { started.push(key); finish.push(resolve); }), () => key > 1);
  }
  queue.cancel(4);
  expect(started).toEqual([]);
  queue.resume();
  expect(started).toEqual([2, 3]);
  queue.pause();
  finish[0]();
  await Promise.resolve();
  queue.commit(1, () => applied.push('stale'));
  queue.commit(1, () => applied.push('latest'));
  queue.commit(2, () => applied.push('gone'));
  queue.cancel(2);
  queue.commit(3, () => applied.push('other'));
  vi.runAllTimers();
  expect(applied).toEqual([]);
  queue.resume();
  expect(started).toEqual([2, 3, 1]);
  vi.runAllTimers();
  expect(applied).toEqual(['before', 'latest', 'other', 'after']);
  finish[1](); finish[2]();
  queue.reset();
});

it('异步读盘单飞，旧磁盘结果不能覆盖刚写入的快照或复活撤销内容', async () => {
  vi.useFakeTimers();
  const reads: Array<(data: unknown) => void> = [];
  vi.stubGlobal('uni', {getStorage: ({success}) => reads.push(success), removeStorageSync: vi.fn(),
    getStorageInfoSync: () => ({keys: []}), setStorageSync: vi.fn()});
  const cache = new CacheController('demo_', () => 'alice', () => '', () => new CachePolicy(2, 3000, 86400000, true));
  const first = cache.warm('calendar', '1', 'alice');
  expect(cache.warm('calendar', '1', 'alice')).toBe(first);
  expect(await cache.warm('calendar', '1', 'bob')).toBeNull();
  const payload = { data: JSON.stringify({ owner: 'alice', key: 'demo_calendar_1', at: Date.now(), data: { value: 1 } }) };
  cache.save('calendar', '1', { value: 2 });
  reads[0](payload);
  expect(await first).toBeNull();
  expect(cache.peek('calendar', '1', 'alice')).toEqual({value: 2});
  expect(cache.peek('calendar', '1', 'bob')).toBeNull();
  cache.drop('calendar', '1');
  const pending = cache.warm('calendar', '1', 'alice');
  cache.drop('calendar', '1');
  reads[1](payload);
  expect(await pending).toBeNull();
  expect(cache.peek('calendar', '1', 'alice')).toBeNull();
  cache.clear();
});

it('首查前恢复磁盘快照，滚动中回包留到停稳，换绑、换号后不再提交', async () => {
  vi.useFakeTimers();
  let stamp = 's1';
  const Flow = loadUtsClass('components/im-message-cards/card-flow.uts', 'CardFlow', {
    getImSessionStamp: () => stamp, getPersistentAuthSessionId: () => 'owner',
    peekChatSnapshot: () => null, warmChatSnapshot: async () => ({ title: '旧标题' }),
  });
  const events: string[] = [];
  const queue = new RefreshQueue(2, () => events.push('before'), () => events.push('after'));
  const flow = new Flow(queue, stamp, '1', () => true, vi.fn(), vi.fn());
  const card = flow.bind('msg');
  queue.pause();
  card.start('vote', '1', data => events.push(data.title), async () => {
    events.push('refresh');
    queue.pause();
    card.commit(() => events.push('新标题'));
  });
  await vi.runAllTimersAsync();
  expect(events).toEqual([]);
  queue.resume();
  await vi.runAllTimersAsync();
  expect(events).toEqual(['before', '旧标题', 'refresh', 'after']);
  queue.resume();
  await vi.runAllTimersAsync();
  expect(events.slice(-3)).toEqual(['before', '新标题', 'after']);
  card.commit(() => events.push('unmounted'));
  card.dispose();
  flow.bind('next').commit(() => events.push('stale'));
  stamp = 's2';
  await vi.runAllTimersAsync();
  expect(events).not.toContain('unmounted');
  expect(events).not.toContain('stale');
});

it.each(['APP-HARMONY', 'APP-ANDROID'])('%s 一帧内合并滚动，定位或卸载可撤销待执行换窗', platform => {
  vi.useFakeTimers();
  const Controller = loadUtsClass('uni_modules/nuwax-virtual-list/core/controller.uts', 'FixedListController', {
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 16), cancelAnimationFrame: clearTimeout,
  }, platform);
  const list = new Controller(68, 700, 8);
  let latest = 0;
  const update = vi.fn(() => latest);
  for (; latest < 30; latest++) list.schedule(update);
  expect(update).not.toHaveBeenCalled();
  vi.advanceTimersByTime(16);
  expect(update).toHaveReturnedWith(30);
  list.schedule(update);
  list.cancel();
  vi.runAllTimers();
  expect(update).toHaveBeenCalledTimes(1);
});

it('卡片实测高度只复用于相同宽度、消息版本和展开态', () => {
  const layouts = new Map();
  const Flow = loadUtsClass('components/im-message-cards/card-flow.uts', 'CardFlow', {
    getPersistentAuthSessionId: () => 'owner',
    peekChatSnapshot: (_kind: string, id: string) => layouts.get(id) ?? null,
    saveChatSnapshot: (_kind: string, id: string, data: unknown) => layouts.set(id, data),
  });
  const flow = new Flow(new RefreshQueue(2, vi.fn(), vi.fn()), 's1', '1', () => true, vi.fn(), vi.fn());
  const row = { msgId: 'm', dataCard: { dataId: 'c' }, revisionAt: 1, msgType: 'schedule' };
  flow.rememberHeight(row, 240, 23, 184);
  expect(layouts.size).toBe(0);
  flow.markReady('m', 'apply');
  flow.rememberHeight(row, 240, 23, 224);
  expect(flow.height(row, 240, 23)).toBe(224);
  expect(flow.height(row, 320, 23)).toBe(0);
  expect(flow.height(row, 240, 0)).toBe(0);
  expect(flow.height({...row, revisionAt: 2}, 240, 23)).toBe(0);
  flow.expanded.add('m:c');
  expect(flow.height(row, 240, 23)).toBe(0);
  flow.rememberHeight(row, 240, 23, 484);
  expect(flow.height(row, 240, 23)).toBe(484);
  flow.expanded.clear();
  expect(flow.height(row, 240, 23)).toBe(224);
});

it('千行高度表随机修正后与逐行累加一致，前插后丢弃过期和已移除行的测量', () => {
  const list = new DynamicListController();
  const heights = Array.from({ length: 1000 }, (_, i) => 60 + i % 87);
  list.rebuild(heights.length, String, () => 'v1', i => heights[i]);
  for (let step = 0; step < 300; step++) {
    const i = (step * 257) % heights.length;
    heights[i] = 90 + step * 3;
    list.measure(String(i), i, heights[i]);
    const end = heights.slice(0, i + 1).reduce((a, b) => a + b, 0);
    expect(list.offsets.at(i + 1)).toBe(end);
    expect(list.offsets.indexAt(end - 1)).toBe(i);
    expect(list.offsets.indexAt(end)).toBe(i + 1);
  }
  list.rebuild(3, i => ['new', '0', '257'][i], i => i === 2 ? 'v2' : 'v1', () => 50);
  expect(list.measured.size).toBe(1);
  expect(list.reserve('0', 1)).toBe(90);
  list.resize(i => i === 1 ? 0 : 70);
  expect(list.offsets.at(3)).toBe(230);
});

it('共享资源同时通知多行，换绑只注销本行，批次去重并允许取消', () => {
  const signals = new RowSignals();
  const first = vi.fn(), second = vi.fn(), other = vi.fn();
  const off = signals.bind('url', first);
  signals.bind('url', second);
  signals.bind('other', other);
  signals.enqueue('url');
  signals.enqueue('url');
  signals.flush();
  off();
  signals.publish('url');
  signals.enqueue('other');
  signals.discard();
  signals.flush();
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(2);
  expect(other).not.toHaveBeenCalled();
});

it('滚动按帧合并，最后一次滚动 160ms 后才解除冻结，离页取消全部任务', () => {
  vi.useFakeTimers();
  const Scheduler = loadUtsClass('uni_modules/nuwax-virtual-list/core/scheduler.uts', 'ListScheduler', {});
  const clock = new Scheduler();
  const frame = vi.fn(), settled = vi.fn(), measure = vi.fn();
  for (let i = 0; i < 8; i++) clock.scroll(Date.now(), frame, settled);
  vi.advanceTimersByTime(80);
  expect(frame).toHaveBeenCalledTimes(1);
  clock.scroll(Date.now(), frame, settled);
  vi.advanceTimersByTime(159);
  expect(settled).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(settled).toHaveBeenCalledTimes(1);
  clock.scroll(Date.now(), frame, settled);
  clock.measure(measure);
  clock.reset();
  vi.runAllTimers();
  expect(frame).toHaveBeenCalledTimes(2);
  expect(settled).toHaveBeenCalledTimes(1);
  expect(measure).not.toHaveBeenCalled();
});

it.each(['APP-ANDROID', 'APP-HARMONY'])('%s 前插结束后可再次保护异步回填，新的手势取消旧校正', platform => {
  vi.useFakeTimers();
  const guard = vi.fn(() => () => {});
  const Anchors = loadUtsClass('uni_modules/nuwax-virtual-list/core/anchors.uts', 'ListAnchors',
    { preserveImPrependAnchor: guard }, platform);
  const rect = (top: number) => ({top, height: 300});
  const body = {getBoundingClientRect: () => rect(30)};
  let rowTop = 80;
  const nodes = new Map([['body', body], ['msg-a', {getBoundingClientRect: () => rect(rowTop)}],
    ['origin', {getBoundingClientRect: () => rect(-70)}]]);
  const view = {bodyId: 'body', originId: 'origin', contentPrefix: 'content-', rowPrefix: 'msg-',
    read: () => nodes, element: (map, key) => map.get(key)};
  const list = new DynamicListController();
  list.index('a', 0, 'v1');
  const scroll = vi.fn();
  const anchors = new Anchors(view, list, () => body, () => 0, () => true, scroll, setTimeout);
  anchors.beforePrepend('msg-a', () => 0, null, vi.fn());
  anchors.beforeContent('msg-a');
  expect(guard).toHaveBeenCalledTimes(1);
  guard.mock.calls[0][2]('done');
  expect(anchors.hasPrepend()).toBe(false);
  anchors.beforeContent('msg-a');
  rowTop += 60;
  anchors.afterCommit();
  vi.advanceTimersByTime(32);
  if (platform === 'APP-HARMONY') expect(scroll).toHaveBeenCalledWith(160);
  else expect(guard).toHaveBeenCalledTimes(2);
  anchors.cancel();
  vi.runAllTimers();
  expect(scroll).toHaveBeenCalledTimes(platform === 'APP-HARMONY' ? 1 : 0);
});

it('鸿蒙首屏等待实际尺寸，观察器先到或列表销毁时停止复核', () => {
  vi.useFakeTimers();
  const Scheduler = loadUtsClass('uni_modules/nuwax-virtual-list/core/scheduler.uts', 'ListScheduler', {}, 'APP-HARMONY');
  const clock = new Scheduler();
  const late = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(false).mockReturnValue(true);
  clock.probeLayout(late);
  vi.runAllTimers();
  expect(late).toHaveBeenCalledTimes(3);
  clock.probeLayout(late);
  clock.cancelProbe();
  clock.probeLayout(late);
  clock.reset();
  vi.runAllTimers();
  expect(late).toHaveBeenCalledTimes(3);
  const missing = vi.fn(() => false);
  clock.probeLayout(missing);
  vi.runAllTimers();
  expect(missing).toHaveBeenCalledTimes(7);
});

it('鸿蒙缓存首屏提前给出末窗位置，仅整屏都是虚拟占位时用当前容器补滚', () => {
  const Anchors = loadUtsClass('uni_modules/nuwax-virtual-list/core/anchors.uts', 'ListAnchors', {}, 'APP-HARMONY');
  const layout = new DynamicListController();
  layout.rebuild(40, String, () => '1', () => 100);
  const body = { isConnected: true, scrollHeight: 4150, scrollTop: 0, scrollTo: vi.fn(),
    getAttribute: () => 'body', getBoundingClientRect: () => ({height: 600}) };
  const root = {isConnected: true, parentElement: body, getBoundingClientRect: () => ({ height: 4100 })};
  const scroll = vi.fn();
  const anchors = new Anchors({bodyId:'body'}, layout, () => root, () => 0, () => true, scroll, vi.fn());
  anchors.primeTail(0, 40, 600);
  expect(scroll).not.toHaveBeenCalled();
  anchors.primeTail(33, 40, 600);
  expect(scroll).toHaveBeenCalledWith(4600);
  anchors.confirmTail(33);
  expect(body.scrollTo).toHaveBeenCalledWith(0, 4150);
  body.scrollTop = 2900;
  anchors.confirmTail(33);
  body.scrollTop = 0;
  root.isConnected = false;
  anchors.confirmTail(33);
  expect(body.scrollTo).toHaveBeenCalledTimes(1);
});
