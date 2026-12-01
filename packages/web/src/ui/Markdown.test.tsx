/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from './Markdown.tsx';

const html = (text: string) => renderToStaticMarkup(<Markdown text={text} />);

test('沒有關上的 <details> 當普通文字顯示，不會卡死', () => {
  const out = html('前面\n<details>\n<summary>技術自檢明細</summary>\n被截斷的明細');
  assert.match(out, /&lt;details&gt;/);
  assert.match(out, /被截斷的明細/);
  assert.doesNotMatch(out, /<details/);
});

test('<details> 和 <summary> 寫在同一行、巢狀的 <details> 都能正確折疊', () => {
  const oneLine = html('<details><summary>之前的檢查點</summary>\n\n- 50% 完成一半\n\n</details>');
  assert.match(oneLine, /<details class="md-details"><summary>之前的檢查點<\/summary>/);
  assert.match(oneLine, /<li><span>50% 完成一半<\/span><\/li>/);

  const nested = html('<details>\n<summary>外層</summary>\n<details>\n<summary>內層</summary>\n內容\n</details>\n外層結尾\n</details>\n後面');
  assert.equal(nested.match(/<details class="md-details">/g)?.length, 2);
  assert.match(nested, /<summary>內層<\/summary><div class="md-details-body"><p class="md-p">內容<\/p><\/div><\/details><p class="md-p">外層結尾<\/p>/);
  assert.match(nested, /<\/details><p class="md-p">後面<\/p><\/div>$/);
});

test('只放行 http/https 鏈接，HTML 一律當文字', () => {
  const out = html('[點我](javascript:alert(1)) <img src=x onerror=alert(1)> [好](https://example.com/a)');
  assert.doesNotMatch(out, /href="javascript/);
  assert.match(out, /&lt;img/);
  assert.match(out, /<a href="https:\/\/example.com\/a" target="_blank" rel="noreferrer">好<\/a>/);
});
