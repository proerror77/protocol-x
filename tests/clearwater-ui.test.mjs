import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  formatBadgeStatus,
  CONTROL_MODE_COLORS,
  CLEARWATER_CORRIDOR_COORDS,
} from '../toc_web/ui/clearwater.js';

test('Clearwater UI badge reflects wave, control mode, alert counts, and zero-spillback posture', () => {
  assert.equal(formatBadgeStatus(null), '清水湾沙盘');
  assert.equal(
    formatBadgeStatus({
      currentWave: 2,
      pressure: { controlMode: 'tidal_single_lane', spillbackVehicles: 14, teeTimeBreachCount: 13 },
    }),
    'Wave 2 · 单线双程潮汐管制 · 告警 27',
  );
  assert.equal(
    formatBadgeStatus({
      currentWave: 3,
      pressure: { controlMode: 'tidal_single_lane', spillbackVehicles: 0, teeTimeBreachCount: 0 },
    }),
    'Wave 3 · 单线双程潮汐管制 · 零倒灌',
  );
  assert.equal(CLEARWATER_CORRIDOR_COORDS.length, 7);
  assert.equal(CONTROL_MODE_COLORS.emergency_all_hold, '#ff5c6c');
});
