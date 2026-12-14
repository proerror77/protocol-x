/** No map coordinates, task identities or provider credentials cross this boundary. */
const routeKey = { type: 'string', pattern: '^[0-9a-f]{64}$' };
const observedAt = { type: 'string', format: 'date-time', pattern: '(Z|[+]00:00)$' };
const provider = { type: 'string', enum: ['google_routes', 'hk_td'] };
const duration = { type: 'integer', minimum: 1, maximum: 86400 };
const nullableDuration = { ...duration, type: ['integer', 'null'] };
const record = properties => ({
  type: 'object', additionalProperties: false, properties, required: Object.keys(properties),
});

export const definition = {
  apiName: 'EvaluateTrafficEta',
  description: 'Advisory shuttle ETA at observation time. Expires after 180 seconds. No dispatch or edits.',
  parameters: record({ routeKey, observedAt, provider, trafficSeconds: duration, staticSeconds: duration }),
  returns: record({
    routeKey, observedAt, provider,
    state: { type: 'string', enum: ['current', 'expired', 'invalid'] },
    expiresAt: { type: 'string', format: 'date-time' },
    etaAt: { type: ['string', 'null'], format: 'date-time' },
    delaySeconds: { type: ['integer', 'null'] },
    trafficSeconds: nullableDuration, staticSeconds: nullableDuration,
    needsReview: { type: 'boolean' },
  }),
};

// The installation loader imports a standalone data URL. Keep this handler self-contained.
export function evaluateTrafficEta(input) {
  const { routeKey, observedAt, provider, trafficSeconds, staticSeconds } = input;
  const seconds = n => Number.isInteger(n) && n > 0 && n <= 86400;
  const when = Date.parse(observedAt);
  if (Object.keys(input).length !== 5 ||
      typeof routeKey !== 'string' || !/^[0-9a-f]{64}$/.test(routeKey) ||
      !['google_routes', 'hk_td'].includes(provider) ||
      !seconds(trafficSeconds) || !seconds(staticSeconds) ||
      typeof observedAt !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+]00:00)$/.test(observedAt) ||
      !Number.isFinite(when) || new Date(when).toISOString().slice(0, 19) !== observedAt.slice(0, 19)) {
    throw new TypeError('Invalid traffic observation');
  }
  const now = Date.now();
  const expiry = when + 180_000;
  const state = when > now ? 'invalid' : now >= expiry ? 'expired' : 'current';
  const current = state === 'current';
  const delaySeconds = current ? trafficSeconds - staticSeconds : null;
  return {
    routeKey, observedAt, provider, state, expiresAt: new Date(expiry).toISOString(),
    etaAt: current ? new Date(when + trafficSeconds * 1000).toISOString() : null,
    delaySeconds, trafficSeconds: current ? trafficSeconds : null,
    staticSeconds: current ? staticSeconds : null,
    needsReview: current && delaySeconds >= 300,
  };
}
