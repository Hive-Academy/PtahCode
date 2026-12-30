import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('live voice opening wiring', () => {
  it('lets live voice read the tab state that the chat layer holds back', () => {
    // The port is optional in the voice services: without this provider they
    // would silently read only the published state and speak no opening while
    // the Command Center is shown.
    const source = readFileSync(join(__dirname, 'app.config.ts'), 'utf8');
    expect(source).toMatch(
      /provide:\s*QUEUED_STREAMING_STATE,\s*useExisting:\s*BatchedUpdateService/,
    );
  });
});
