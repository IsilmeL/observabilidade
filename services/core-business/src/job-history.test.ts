import { describe, expect, it } from 'vitest';
import { HISTORY_SIZE, JobHistory } from './job-history.js';

describe('JobHistory', () => {
  it('starts empty, with a capacity of 50 by default', () => {
    const history = new JobHistory<string>();
    expect(HISTORY_SIZE).toBe(50);
    expect(history.capacity).toBe(50);
    expect(history.list()).toEqual([]);
  });

  it('lists the jobs newest first', () => {
    const history = new JobHistory<string>();
    history.add('a');
    history.add('b');
    history.add('c');
    expect(history.list()).toEqual(['c', 'b', 'a']);
  });

  it('drops the oldest jobs beyond its capacity', () => {
    const history = new JobHistory<number>(3);
    for (let i = 1; i <= 5; i++) history.add(i);
    expect(history.list()).toEqual([5, 4, 3]);
  });

  it('list returns a copy: changing it does not change the history', () => {
    const history = new JobHistory<string>();
    history.add('a');
    const listed = history.list();
    listed.push('intruder');
    listed.length = 0;
    expect(history.list()).toEqual(['a']);
  });
});
