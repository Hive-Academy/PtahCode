import { parseSpaceServerUrl } from './space-server-url';

describe('parseSpaceServerUrl', () => {
  it.each([
    ['https://App.Example.com/mcp', 'https://app.example.com/mcp'],
    ['https://app.example.com', 'https://app.example.com/'],
    ['http://127.0.0.1:4100/mcp', 'http://127.0.0.1:4100/mcp'],
    ['http://localhost:4100/mcp', 'http://localhost:4100/mcp'],
    ['http://[::1]:4100/mcp', 'http://[::1]:4100/mcp'],
  ])('accepts %s', (raw, expected) => {
    expect(parseSpaceServerUrl(raw)).toBe(expected);
  });

  it.each([
    '',
    'app.example.com/mcp',
    'http://app.example.com/mcp',
    'http://127.0.0.1.example.com/mcp',
    'http://localhost.example.com/mcp',
    'https://user:pass@app.example.com/mcp',
    'https://user@app.example.com/mcp',
    'https://app.example.com/mcp#part',
    'https://app.example.com/mcp#',
    'wss://app.example.com/mcp',
    'file:///etc/passwd',
    'javascript:alert(1)',
    `https://app.example.com/${'a'.repeat(2048)}`,
  ])('refuses %s', (raw) => {
    expect(parseSpaceServerUrl(raw)).toBeNull();
  });
});
