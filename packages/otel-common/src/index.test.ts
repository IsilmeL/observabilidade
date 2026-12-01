import { describe, expect, it } from 'vitest';
import { listenPort } from './index.js';

describe('listenPort', () => {
  it('uses the service default when PORT is not set', () => {
    expect(listenPort(undefined, 3002)).toBe(3002);
  });

  it('uses the service default when PORT is empty', () => {
    expect(listenPort('', 3002)).toBe(3002);
  });

  it('uses PORT when it is set, including 0 for a random port in tests', () => {
    expect(listenPort('4100', 3002)).toBe(4100);
    expect(listenPort('0', 3002)).toBe(0);
  });
});
