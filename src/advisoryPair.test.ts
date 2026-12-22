import { expect, test } from 'bun:test';
import { issueFor, pairOf, trackerOf } from './advisoryPair';

const TRACKER = 'acme/sec-tracker';
const GHSA = 'GHSA-4qqm-qm4c-g86w';

test('the tracker comes from the environment, and only as owner/repo', () => {
  expect(trackerOf({ AWRIT_ADVISORY_TRACKER: TRACKER })).toBe(TRACKER);
  expect(trackerOf({})).toBeUndefined();
  expect(trackerOf({ AWRIT_ADVISORY_TRACKER: 'acme' })).toBeUndefined();
  expect(trackerOf({ AWRIT_ADVISORY_TRACKER: 'acme/x/../y' })).toBeUndefined();
});

test('an advisory page asks for its tracking issue', () => {
  const url = `https://github.com/acme/node/security/advisories/${GHSA}`;
  expect(pairOf(url, 'whatever', TRACKER)).toEqual({ lookup: GHSA });
  expect(pairOf(`${url}?tab=x#y`, '', TRACKER)).toEqual({ lookup: GHSA });
});

test('a tracking issue links back to the advisory named by its title', () => {
  const url = 'https://github.com/acme/sec-tracker/issues/959';
  const title = `${GHSA} — node — severity:critical (sepia-rabbit) · Issue #959 · acme/sec-tracker`;
  expect(pairOf(url, title, TRACKER)).toEqual({
    url: `https://github.com/acme/node/security/advisories/${GHSA}`,
  });
});

test('nothing to pair off GitHub, without a tracker, or on other pages', () => {
  const advisory = `https://github.com/acme/node/security/advisories/${GHSA}`;
  expect(pairOf(advisory, '', undefined)).toBeNull();
  expect(pairOf(`https://evil.example/acme/node/security/advisories/${GHSA}`, '', TRACKER)).toBeNull();
  expect(pairOf('https://github.com/acme/node/issues/3', `${GHSA} — node — x`, TRACKER)).toBeNull();
  expect(pairOf('https://github.com/acme/sec-tracker/issues/7', 'Backport list for 2.1', TRACKER)).toBeNull();
  expect(pairOf('https://github.com/acme/node/security/advisories/GHSA-nope', '', TRACKER)).toBeNull();
});

test('a title naming a repo that is not a plain name pairs with nothing', () => {
  const url = 'https://github.com/acme/sec-tracker/issues/1';
  expect(pairOf(url, `${GHSA} — ../../evil — x`, TRACKER)).toBeNull();
});

test('the tracking issue is the one whose title starts with the GHSA id', () => {
  const results = [
    { title: `Backport list mentioning ${GHSA}`, url: 'https://github.com/acme/sec-tracker/issues/920' },
    { title: `${GHSA} — node — severity:critical`, url: 'https://github.com/acme/sec-tracker/issues/959' },
  ];
  expect(issueFor(GHSA, TRACKER, results)).toBe('https://github.com/acme/sec-tracker/issues/959');
  expect(issueFor(GHSA, TRACKER, results.slice(0, 1))).toBeUndefined();
});

test('a search result outside the tracker is never offered', () => {
  const results = [{ title: `${GHSA} — node — x`, url: 'https://github.com/other/repo/issues/1' }];
  expect(issueFor(GHSA, TRACKER, results)).toBeUndefined();
});
