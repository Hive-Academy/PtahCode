import { StatusPublisher } from './status-publisher';
import { initialStatus } from './remote-access-status';
it('publishes immediately, bounds continuous changes and cancels pending delivery', () => {
  jest.useFakeTimers();
  try {
    const notify = jest.fn();
    const view = initialStatus({ local: 47811, tailnet: 47812 });
    const publisher = new StatusPublisher(
      { now: Date.now, setInterval, clearInterval, setTimeout, clearTimeout },
      { notify },
      () => ({ ...view }),
    );
    publisher.change();
    expect(notify).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 10; i++) {
      view.revision++;
      publisher.change();
      jest.advanceTimersByTime(50);
    }
    expect(notify.mock.calls.map((call) => call[1].revision)).toEqual([
      0, 5, 10,
    ]);
    publisher.change();
    publisher.dispose();
    jest.advanceTimersByTime(500);
    expect(notify).toHaveBeenCalledTimes(3);
  } finally {
    jest.useRealTimers();
  }
});
