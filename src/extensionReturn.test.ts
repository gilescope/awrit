import { expect, test } from 'bun:test';
import { createReturnPoints } from './extensionReturn';

function tab(index: number) {
  const went: number[] = [];
  return { went, navigationHistory: { getActiveIndex: () => index, goToIndex: (i: number) => went.push(i) } };
}

test('closing a tab an extension borrowed goes back to where the user was', () => {
  const points = createReturnPoints<ReturnType<typeof tab>>();
  const page = tab(3);
  points.borrow(page);
  expect(points.giveBack(page)).toBe(true);
  expect(page.went).toEqual([3]);
});

test('the first borrow is the place to return to, however many pages follow', () => {
  const points = createReturnPoints<ReturnType<typeof tab>>();
  const first = tab(3);
  points.borrow(first);
  points.borrow(Object.assign(first, { navigationHistory: { ...first.navigationHistory, getActiveIndex: () => 5 } }));
  points.giveBack(first);
  expect(first.went).toEqual([3]);
});

test('a tab nobody borrowed ignores a close, and a return happens once', () => {
  const points = createReturnPoints<ReturnType<typeof tab>>();
  const page = tab(2);
  expect(points.giveBack(page)).toBe(false);
  points.borrow(page);
  points.giveBack(page);
  expect(points.giveBack(page)).toBe(false);
  expect(page.went).toEqual([2]);
});

// The extension host also reports a tab the user closed: its page is gone by then.
test('a borrowed tab that has been destroyed is forgotten, not navigated', () => {
  const points = createReturnPoints<ReturnType<typeof tab> & { isDestroyed(): boolean }>();
  const page = Object.assign(tab(1), { isDestroyed: () => false });
  points.borrow(page);
  page.isDestroyed = () => true;
  page.navigationHistory.goToIndex = () => { throw new Error('Object has been destroyed'); };
  expect(points.giveBack(page)).toBe(false);
});
