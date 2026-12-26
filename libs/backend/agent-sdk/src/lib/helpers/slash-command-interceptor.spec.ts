import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import { SlashCommandInterceptor } from './slash-command-interceptor';
it('canonicalizes only clear and only on opt-in', () => {
  const interceptor = new SlashCommandInterceptor({
    debug: jest.fn(),
  } as unknown as Logger);
  expect(interceptor.intercept('/ClEaR')).toMatchObject({
    action: 'new-query',
    commandName: 'ClEaR',
  });
  expect(interceptor.intercept('/ClEaR arg', true)).toEqual({
    action: 'native',
    commandName: 'clear',
    rawCommand: '/ClEaR arg',
    args: 'arg',
  });
  expect(interceptor.intercept('/Usage', true)).toMatchObject({
    commandName: 'Usage',
  });
});
