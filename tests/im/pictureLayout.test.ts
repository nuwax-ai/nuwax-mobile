import { expect, it } from 'vitest';
import { ImMsgAtt, ImMsgRow } from '@/pages/message/components/chat-view-model/message-types.uts';
import { pictureBoxStyle, pictureContentHeight } from '@/pages/message/components/chat-view-model/picture-layout.uts';

it('超宽截图在单图和图文内均不超宽，保留最小点击高度', () => {
  expect(pictureBoxStyle(false, 1276, 152, 252)).toMatchObject({ width: '252px', height: '48px' });
  expect(pictureBoxStyle(true, 1276, 152, 252)).toMatchObject({ width: '222px', height: '48px' });
  expect(pictureBoxStyle(true, 1276, 152, 64).width).toBe('34px');
});

it('普通横图按内容区等比缩小，竖图保留原有尺寸，长截图有高度上限', () => {
  expect(pictureBoxStyle(true, 1600, 900, 254)).toMatchObject({ width: '224px', height: '126px' });
  expect(pictureBoxStyle(false, 400, 600, 252)).toEqual({ width: '150px', height: '225px' });
  expect(pictureBoxStyle(false, 300, 6000, 252)).toEqual({ width: '48px', height: '450px' });
});

it('混排附件按各自比例和间距累加，旧消息未提供尺寸时也能稳定占位', () => {
  const row = new ImMsgRow();
  row.imageAtts = [new ImMsgAtt(), Object.assign(new ImMsgAtt(), { width: 1276, height: 152 }),
    Object.assign(new ImMsgAtt(), { width: 300, height: 6000 })];
  expect(pictureContentHeight(row, 252)).toBe(130 + 48 + 390 + 3 * 6);
});
