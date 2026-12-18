import { AllowedAuthorities } from './origin-policy';
import { HostObservation } from './host-observation';
it('only logs a loopback rewrite to a known authority, once per minute', () => {
  const clock = { now: () => 0 };
  const allowed = new AllowedAuthorities(1000, clock);
  allowed.setManual({ host: 'ptah.example', port: 443 }, true);
  const log = { event: jest.fn() };
  const observer = new HostObservation(clock, log);
  const headers = {
    host: 'localhost:1000',
    'x-forwarded-host': 'PTAH.example:443',
    'x-forwarded-proto': 'https',
  };
  observer.observe(
    { ...headers, 'x-forwarded-host': 'wrong.example' },
    allowed,
  );
  observer.observe({ ...headers, 'x-forwarded-proto': 'http' }, allowed);
  observer.observe({ ...headers, host: 'ptah.example' }, allowed);
  expect(log.event).not.toHaveBeenCalled();
  observer.observe(headers, allowed);
  observer.observe(headers, allowed);
  expect(log.event).toHaveBeenCalledTimes(1);
  expect(log.event).toHaveBeenCalledWith('host-observation', {
    result: 'rewritten',
  });
  expect(allowed.matchHost('ptah.example')?.class).toBe('tailnet-manual');
});
