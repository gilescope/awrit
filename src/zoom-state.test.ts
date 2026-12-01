import { expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('saving one origin keeps zoom saved earlier for other origins', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awrit-zoom-'));
  process.env.XDG_DATA_HOME = data;
  const file = path.join(data, 'awrit', 'zoom-state.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ 'https://old.example': 1.5 }));

  const { setZoomFactor, saveZoomState } = await import('./zoom-state');
  setZoomFactor('https://new.example', 2);
  await saveZoomState();

  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({
    'https://old.example': 1.5,
    'https://new.example': 2,
  });
});

test('AWRIT_DEFAULT_ZOOM is the zoom of a site with none saved, within sane bounds', async () => {
  const { defaultZoom } = await import('./zoom-state');
  expect(defaultZoom({})).toBe(1);
  expect(defaultZoom({ AWRIT_DEFAULT_ZOOM: '1.5' })).toBe(1.5);
  for (const bad of ['', 'big', '0', '-2', '0.2', '9']) {
    expect(defaultZoom({ AWRIT_DEFAULT_ZOOM: bad })).toBe(1);
  }
});

test('AWRIT_UI_ZOOM scales the top bar, within the same bounds', async () => {
  const { uiZoom } = await import('./zoom-state');
  expect(uiZoom({})).toBe(1);
  expect(uiZoom({ AWRIT_UI_ZOOM: '1.5' })).toBe(1.5);
  expect(uiZoom({ AWRIT_UI_ZOOM: '40' })).toBe(1);
});
