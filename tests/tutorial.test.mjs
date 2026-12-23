import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveTutorialSteps, TUTORIAL_KEY, ADVANCED_KEY, tutorialDone, advancedTutorialDone } from '../src/client/tutorial.js';

test('tutorial storage keys and safe getters', () => {
  assert.equal(TUTORIAL_KEY, 'dd_tutorial_done');
  assert.equal(ADVANCED_KEY, 'dd_tutorial_advanced_done');
  assert.equal(tutorialDone(), false);
  assert.equal(advancedTutorialDone(), false);
});

test('basic course keeps the five original lessons', () => {
  const steps = resolveTutorialSteps('basic');
  assert.deepEqual(steps.map((s) => s.id), ['lock', 'thrust', 'fire', 'map', 'pause']);
  assert.ok(steps.every((s) => s.track === 'basic'));
  assert.ok(steps.every((s) => s.title && s.text && s.hint));
});

test('advanced course adds boost, flare, comms and briefing lessons', () => {
  const steps = resolveTutorialSteps('advanced');
  assert.deepEqual(steps.map((s) => s.id), ['boost', 'flare', 'comms', 'briefing']);
  assert.ok(steps.every((s) => s.track === 'advanced'));
  assert.ok(steps.every((s) => s.title && s.text && s.hint));
});

test('auto track runs the full course for new pilots', () => {
  const steps = resolveTutorialSteps('auto', false);
  assert.deepEqual(steps.map((s) => s.id), ['lock', 'thrust', 'fire', 'map', 'pause', 'boost', 'flare', 'comms', 'briefing']);
  assert.equal(new Set(steps.map((s) => s.id)).size, steps.length);
});

test('auto track runs advanced lessons only after the basics are done', () => {
  assert.deepEqual(resolveTutorialSteps('auto', true).map((s) => s.id), ['boost', 'flare', 'comms', 'briefing']);
  assert.deepEqual(resolveTutorialSteps(undefined, true).map((s) => s.id), ['boost', 'flare', 'comms', 'briefing']);
  assert.deepEqual(resolveTutorialSteps('unknown', false).map((s) => s.id).slice(0, 5), ['lock', 'thrust', 'fire', 'map', 'pause']);
});

test('resolved steps are copies', () => {
  const a = resolveTutorialSteps('advanced');
  a[0].title = 'changed';
  assert.notEqual(resolveTutorialSteps('advanced')[0].title, 'changed');
});
