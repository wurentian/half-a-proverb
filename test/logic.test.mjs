import assert from 'node:assert/strict';
import { test } from 'node:test';
import { norm, tidy, buildOptions, scoreRound, pickQuote, makeCode, POINTS } from '../logic.js';

test('points', () => assert.deepEqual(POINTS, { right: 2, fooled: 1 }));

test('tidy gives every ending the same shape', () => {
  assert.equal(tidy('  The Moon laughs!! '), 'the Moon laughs!!');
  assert.equal(tidy('"it never becomes a crocodile"'), 'it never becomes a crocodile.');
  assert.equal(tidy('… cut once...'), 'cut once.');
  assert.equal(tidy('I will not.'), 'I will not.');
  assert.equal(tidy('   '), '');
});

test('norm ignores case and punctuation', () => {
  assert.equal(norm('Cut ONCE.'), norm('cut once'));
});

test('buildOptions merges real matches and duplicate fakes', () => {
  const { options, matched } = buildOptions('cut once.', { a: 'Cut once', b: 'the moon', c: 'The Moon.', d: 'run' }, () => 0.3);
  assert.deepEqual(matched, ['a']);
  assert.equal(options.length, 3);
  assert.equal(options.filter(o => o.real).length, 1);
  assert.deepEqual(options.find(o => norm(o.text) === 'the moon').authors, ['b', 'c']);
  assert.deepEqual(options.map(o => o.id).sort(), ['o1', 'o2', 'o3']);
});

test('scoreRound: 2 for the real one, 1 per vote fooled', () => {
  const options = [
    { id: 'o1', real: true, authors: [] },
    { id: 'o2', real: false, authors: ['b', 'c'] },
    { id: 'o3', real: false, authors: ['h'] },
    { id: 'o4', real: false, authors: ['d'] },
  ];
  const { gains, voters } = scoreRound(options, ['a'], { h: 'o1', b: 'o3', c: 'o1', d: 'o2', a: 'o1' });
  assert.deepEqual(gains, { a: 2, h: 3, b: 1, c: 3 });
  assert.deepEqual(voters.o1, ['c', 'h']);
});

test('scoreRound ignores a vote for your own ending', () => {
  const options = [{ id: 'o1', real: true, authors: [] }, { id: 'o2', real: false, authors: ['b'] }];
  assert.deepEqual(scoreRound(options, [], { b: 'o2' }).gains, {});
});

test('pickQuote avoids used and resets when exhausted', () => {
  const qs = [{ id: 1 }, { id: 2 }];
  assert.equal(pickQuote(qs, [1]).quote.id, 2);
  assert.equal(pickQuote(qs, [1, 2]).reset, true);
});

test('makeCode is 4 capital letters', () => assert.match(makeCode(), /^[A-Z]{4}$/));
