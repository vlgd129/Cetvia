import assert from 'node:assert/strict';
import test from 'node:test';
import { douyinFeedState, douyinPageIssue, douyinVideoState } from '../cetviabridge/abilities/douyin-read.mjs';

function card(id, title, visible = true) {
  return {
    getClientRects: () => visible ? [{}] : [],
    getAttribute: name => name === 'data-aweme-id' ? id : null,
    matches: () => false,
    querySelector: () => null,
    innerText: title,
    closest: () => null,
  };
}

test('Douyin feed cards expose stable work links and skip hidden recommendations', () => {
  const original = globalThis.document;
  try {
    const visible = card('1234567890123456', '精选标题');
    const hidden = card('9876543210123456', '隐藏标题', false);
    globalThis.document = {
      querySelectorAll: selector => selector.includes('discover-video-card-item')
        ? [visible, hidden] : [],
      title: '抖音精选',
      body: { innerText: '当前精选内容' },
    };
    const state = douyinFeedState(false);
    assert.deepEqual(state.entries, [{
      href: 'https://www.douyin.com/video/1234567890123456',
      title: '精选标题',
    }]);
  } finally {
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  }
});

test('Douyin video state includes a verification interstitial title', () => {
  const original = globalThis.document;
  try {
    globalThis.document = { querySelector: () => null, title: '验证码中间页', body: { innerText: '' } };
    assert.match(douyinPageIssue(douyinVideoState().text), /网页验证/);
  } finally {
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  }
});

