/**
 * Server clock. Tests and the test build set TEST_CLOCK (an ISO time) so that no test depends on
 * the real time (PA4 Section 2.5). Production reads the real time.
 */
function now() {
  const fixed = process.env.TEST_CLOCK;
  return fixed ? Date.parse(fixed) : Date.now();
}

module.exports = { now };
