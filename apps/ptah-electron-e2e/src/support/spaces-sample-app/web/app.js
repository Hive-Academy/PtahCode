/**
 * The sample dashboard. It speaks the MCP Apps bridge (spec 2026-01-26) and
 * the `ptah.live/space` extension through `postMessage` to its parent frame.
 */
const pending = new Map();
let nextId = 1;
let currentPath = null;
let loadedRecords = [];
const selected = new Map();

const post = (message) =>
  window.parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
const notify = (method, params = {}) => post({ method, params });
const request = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    post({ id, method, params });
  });

const byId = (id) => document.getElementById(id);

async function callTool(name, args = {}) {
  try {
    const result = await request('tools/call', { name, arguments: args });
    if (result.isError) throw new Error(result.content?.[0]?.text ?? name);
    byId('status').textContent = '';
    return result.structuredContent;
  } catch (error) {
    if (error.data?.httpStatus === 401) byId('reconnect').hidden = false;
    // The app decides about a failed call. It never sends it again by itself.
    byId('status').textContent = `${name} failed: ${error.message}`;
    throw error;
  }
}

function sendSelection() {
  notify('ptah/space/selection-changed', {
    items: [...selected].map(([id, label]) => ({ type: 'record', id, label })),
  });
}

function recordRow(record) {
  const row = document.createElement('li');
  row.dataset.id = record.id;

  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = selected.has(record.id);
  box.addEventListener('change', () => {
    if (box.checked) selected.set(record.id, record.name);
    else selected.delete(record.id);
    sendSelection();
  });

  const label = document.createElement('label');
  label.append(box, ` ${record.name}: ${record.status}`);
  row.append(label);

  if (record.status === 'waiting') {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Mark done';
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        await callTool('update_record', { id: record.id, status: 'done' });
      } catch {
        // `callTool` shows the failure. The user can press the button again.
        button.disabled = false;
        return;
      }
      notify('ptah/space/menu-changed');
      await load('/records');
    });
    row.append(button);
  }
  return row;
}

async function load(path) {
  if (path === '/records') {
    const { records } = await callTool('list_records');
    loadedRecords = records;
    byId('records').replaceChildren(...records.map(recordRow));
  } else {
    const summary = await callTool('record_summary');
    byId('waiting').textContent = String(summary.waiting);
    byId('total').textContent = String(summary.total);
  }
}

function activeRecordItem() {
  const firstSelected = selected.entries().next();
  if (!firstSelected.done) {
    const [id, label] = firstSelected.value;
    return { type: 'record', id, label };
  }
  const first = loadedRecords[0];
  return first ? { type: 'record', id: first.id, label: first.name } : null;
}

async function askAboutRecord() {
  const status = byId('prompt-status');
  const item = activeRecordItem();
  try {
    const result = await request('ptah/space/submit-prompt', {
      prompt: 'Why did this record change yesterday?',
      path: currentPath ?? '/records',
      items: item ? [item] : [],
    });
    status.textContent = result?.delivered ? 'delivered' : 'unknown';
  } catch (error) {
    status.textContent = String(error.code ?? error.message);
  }
}

async function show(path, highlight = []) {
  const page =
    document.querySelector(`[data-page="${CSS.escape(path)}"]`) ??
    document.querySelector('[data-page="/overview"]');
  currentPath = page.dataset.page;
  for (const section of document.querySelectorAll('[data-page]')) {
    section.hidden = section !== page;
  }
  notify('ptah/space/location-changed', {
    path: currentPath,
    title: page.querySelector('h1').textContent,
  });
  await load(currentPath);
  const marked = new Set(highlight.map((item) => item.id));
  for (const row of document.querySelectorAll('#records li')) {
    row.dataset.highlight = String(marked.has(row.dataset.id));
  }
}

function applyContext(context = {}) {
  if (context.theme) document.documentElement.dataset.theme = context.theme;
  if (context.locale) {
    document.documentElement.lang = context.locale;
    document.documentElement.dir = /^(ar|fa|he|ur)\b/i.test(context.locale)
      ? 'rtl'
      : 'ltr';
  }
}

async function onRequest({ id, method, params }) {
  if (method === 'ping' || method === 'ui/resource-teardown') {
    post({ id, result: {} });
  } else if (method === 'ptah/space/navigate') {
    try {
      await show(params.path, params.highlight);
      post({ id, result: { path: currentPath } });
    } catch (error) {
      // A request always gets a reply, so that the host does not wait for it.
      post({ id, error: { code: -32603, message: error.message } });
    }
  } else {
    post({ id, error: { code: -32601, message: 'Method not found' } });
  }
}

function onNotification({ method, params }) {
  if (method === 'ui/notifications/tool-input') {
    void show(params.arguments?.path ?? '/overview');
  } else if (method === 'ui/notifications/host-context-changed') {
    applyContext(params);
  } else if (method === 'ptah/space/visibility-changed') {
    document.documentElement.dataset.visible = String(params.visible);
  }
}

window.addEventListener('message', ({ source, data }) => {
  if (source !== window.parent || data?.jsonrpc !== '2.0') return;
  if (data.method) {
    if (data.id === undefined) onNotification(data);
    else void onRequest(data);
    return;
  }
  const waiting = pending.get(data.id);
  if (!waiting) return;
  pending.delete(data.id);
  if (data.error) {
    waiting.reject(
      Object.assign(new Error(data.error.message), {
        code: data.error.code,
        data: data.error.data,
      }),
    );
  } else {
    waiting.resolve(data.result);
  }
});

byId('ask-about-this').addEventListener('click', () => {
  void askAboutRecord();
});

const { hostContext } = await request('ui/initialize', {
  protocolVersion: '2026-01-26',
  appInfo: { name: 'spaces-sample-app', version: '1.0.0' },
  appCapabilities: {},
});
applyContext(hostContext);
byId('status').textContent = '';
notify('ui/notifications/initialized');
