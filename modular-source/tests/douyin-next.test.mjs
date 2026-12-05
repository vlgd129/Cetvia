import assert from 'node:assert/strict';
import test from 'node:test';
import { douyinPageLocationGuard, readDouyinFeedPage } from '../cetviabridge/abilities/douyin-read.mjs';

const link = id => 'https://www.douyin.com/video/' + id;

function fixture(pages) {
  let scrolls = 0;
  const wheel = { x: 400, y: 200, deltaY: 400 };
  return {
    get scrolls() { return scrolls; },
    page: {
      evaluate: async () => wheel,
      async scroll(target) {
        assert.deepEqual(target, wheel);
        scrolls++;
        return true;
      },
    },
    wait: async () => pages[Math.min(scrolls, pages.length - 1)],
  };
}
const cards = (...ids) => ({ entries: ids.map(id => ({ href: link(id), title: '精选作品' })), text: '抖音精选' });

test('a shared or already viewed clip is excluded as the feed scrolls across virtualized cards', async () => {
  const current = '123456789';
  const feed = fixture([cards(current), cards(current, '234567890'), cards('234567890', '345678901')]);
  const state = await readDouyinFeedPage(feed.page, feed.wait, new Set([link(current)]));
  assert.equal(feed.scrolls, 2);
  assert.deepEqual(state.entries.map(entry => entry.href), [link('234567890'), link('345678901')]);
});

test('a feed with no new work stops after bounded scrolls and returns no repeated result', async () => {
  const source = '123456789';
  const feed = fixture([cards(source)]);
  const state = await readDouyinFeedPage(feed.page, feed.wait, new Set([link(source)]));
  assert.equal(feed.scrolls, 4);
  assert.equal(state.entries.length, 0);
});

test('a verification page stops the feed without another scroll or a cached result', async () => {
  const blocked = { entries: [], text: '请完成安全验证' };
  const feed = fixture([cards('123456789'), blocked]);
  const state = await readDouyinFeedPage(feed.page, feed.wait);
  assert.deepEqual(state, blocked);
  assert.equal(feed.scrolls, 1);
});

test('the featured feed accepts its canonical forms and excludes other pages', () => {
  const allowed = new Function('location', 'return (' + douyinPageLocationGuard('https://www.douyin.com/jingxuan') + ');');
  for (const address of ['/', '/jingxuan/', '/jingxuan/123456789']) {
    assert.equal(allowed(new URL(address, 'https://www.douyin.com')), true);
  }
  for (const address of ['https://www.douyin.com/user/self', 'https://example.org/jingxuan']) {
    assert.equal(allowed(new URL(address)), false);
  }
});
