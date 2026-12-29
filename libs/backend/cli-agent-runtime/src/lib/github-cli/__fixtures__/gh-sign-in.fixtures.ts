// Noninteractive prompt text from cli/cli v2.108.0, internal/authflow/flow.go.
export const SIGN_IN_DEVICE_ADDRESS = 'https://github.com/login/device';
export const SIGN_IN_DEVICE_CODE = 'AB12-CD34';

export const signInStderrParts = {
  recognized: [
    '\u001b[36m! First copy your one-time code: ',
    'AB12-',
    'CD34\u001b[0m\nOpen this URL to continue in your web browser: ',
    'https://github.com/login/device\n',
  ],
  alternatePrompt: ['Enter code: AB12-CD34\n', `${SIGN_IN_DEVICE_ADDRESS}\n`],
  alternateAddress: [
    '! First copy your one-time code: AB12-CD34\n',
    'https://example.test/login/device\n',
  ],
  expired: ['error: expired_token\n'],
  denied: ['error: access_denied\n'],
  network: ['unable to access GitHub: connection refused\n'],
} as const;

export const signInTerminalPaths = {
  posix: "/opt/Ptah's Tools/gh",
  windows: "C:\\Users\\Test User\\Ptah's Tools\\gh.exe",
} as const;
