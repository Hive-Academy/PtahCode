import { TestBed } from '@angular/core/testing';
import { COMMAND_CENTER_ORIGIN_STAMP } from './command-center-origin-stamp';

it('provides a no-op stamp when the host has no adapter', () => {
  TestBed.configureTestingModule({});
  const stamp = TestBed.inject(COMMAND_CENTER_ORIGIN_STAMP);
  expect(stamp.stamp('/workspace', 'session')).toBeUndefined();
});
