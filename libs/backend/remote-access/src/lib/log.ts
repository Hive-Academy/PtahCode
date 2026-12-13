export type ClientIdReference = (id: string) => string;
const fields = new Set([
  'state',
  'reason',
  'method',
  'deviceId',
  'clientId',
  'routeId',
  'status',
  'code',
  'kind',
  'count',
  'port',
  'cliExit',
  'classification',
  'promptId',
  'source',
  'outcome',
  'winner',
  'type',
  'result',
  'authority',
]);
export function redactRemoteText(text: string): string {
  return text
    .replace(/ptr1\.[^\s,;"'<>]*/gi, '[redacted]')
    .replace(/[a-f0-9]{64}/gi, '[redacted]')
    .replace(/[0-9A-HJKMNP-TV-Z]{4}-?[0-9A-HJKMNP-TV-Z]{4}/g, '[redacted]')
    .replace(/[\r\n]/g, ' ')
    .slice(0, 200);
}
export function createRemoteLog(
  write: (line: string) => void,
  clientIdReference: ClientIdReference,
) {
  return {
    event(name: string, values: Readonly<Record<string, unknown>> = {}): void {
      const parts = ['[remote-access]', redactRemoteText(name)];
      for (const [key, value] of Object.entries(values)) {
        if (!fields.has(key)) continue;
        if (key === 'clientId' || key === 'promptId') {
          if (typeof value === 'string')
            parts.push(key + '=' + clientIdReference(value));
        } else if (
          typeof value === 'string' ||
          typeof value === 'number' ||
          typeof value === 'boolean'
        ) {
          parts.push(key + '=' + redactRemoteText(String(value)));
        }
      }
      write(parts.join(' '));
    },
  };
}
export type RemoteLog = ReturnType<typeof createRemoteLog>;
