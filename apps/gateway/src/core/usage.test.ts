import { describe, expect, it } from 'vitest';

import { usagePeriod } from './usage';

describe('usagePeriod', () => {
  it('es YYYY-MM en UTC', () => {
    expect(usagePeriod(new Date('2026-09-03T23:59:59.000Z'))).toBe('2026-09');
    expect(usagePeriod(new Date('2026-01-01T00:00:00.000Z'))).toBe('2026-01');
  });
});
