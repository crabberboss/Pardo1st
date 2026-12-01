const $ = selector => document.querySelector(selector);
const storageKey = 'pardo-agent-sessions-v1';
const preferencesKey = 'pardo-agent-appearance-v1';
let sessions = [];
let active = sessions[0]?.id || null;
let sessionReady = false;
let sessionSaveQueue = Promise.resolve();
let sessionSaveWarningShown = false;
let busy = false;
let pardoUrl = '';
let pardoTheme = 'paper';
let providerConfigs = {};
let providerLabels = {};
let channelResults = {};
let pendingAttachment = null;
let appearanceSettings = {theme:'pardo', 'font-size':'normal', density:'comfortable'};
let activeModelIdentity = '';
let menuSessionId = null;
let menuAnchor = null;
let editingSessionId = null;
let deletingSessionId = null;
const pinSvg = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8 3h8l-1.2 5 2.7 2.7V13H6.5v-2.3L9.2 8 8 3Zm4 10v8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const activity = document.createElement('div');
activity.id = 'agent-activity';
activity.setAttribute('role', 'status');
activity.setAttribute('aria-live', 'polite');
activity.hidden = true;
$('.composer-wrap').prepend(activity);
let activitySequence = 0;
let agentActivitySequence = 0;
async function pollActivity() {
  try {
    const response = await fetch(`/api/ui-events?after=${activitySequence}`);
    if (response.ok) {
      const data = await response.json();
      activitySequence = data.sequence || activitySequence;
      for (const event of data.events || []) {
        if (event.type === 'command.started') activity.textContent = `正在操作帕朵一号：${event.data.action}`;
        else if (event.type === 'command.completed') activity.textContent = event.data.result?.ok ? '帕朵窗口已执行操作' : `操作失败：${event.data.result?.error || '未知错误'}`;
        else if (event.type === 'ui.state' && event.data.view) activity.textContent = `帕朵当前页面：${event.data.view}`;
      }
    }
    const agentResponse = await fetch(`/api/agent-events?after=${agentActivitySequence}`);
    if (agentResponse.ok) {
      const agentData = await agentResponse.json();
      agentActivitySequence = agentData.sequence || agentActivitySequence;
      for (const event of agentData.events || []) {
        if (event.type === 'thinking') activity.textContent = event.detail;
        else if (event.type === 'tool.started') activity.textContent = `正在调用 ${toolNames[event.detail] || event.detail}…`;
        else if (event.type === 'tool.completed') activity.textContent = `${toolNames[event.detail] || event.detail}已执行，正在核对结果…`;
        else if (event.type === 'error') activity.textContent = `操作失败：${event.detail}`;
      }
    }
  } catch (_) {}
}
async function pollWorkspace() {
  try {
    const response = await fetch('/api/ui-state');
    if (!response.ok) return;
    const state = await response.json();
    if (state.job && ['queued', 'running'].includes(state.job.status)) {
      activity.hidden = false;
      activity.textContent = `帕朵任务${state.job.status === 'queued' ? '排队中' : '进行中'}${state.job.progress == null ? '' : ` · ${state.job.progress}%`}${state.job.message ? ` · ${state.job.message}` : ''}`;
    } else if (!busy) activity.hidden = true;
  } catch (_) {}
}
setInterval(pollWorkspace, 1500);

function setModelHealth(state, detail) {
  const dot = $('#model-indicator');
  dot.className = `model-indicator ${state}`;
  const status = {pending:'待检测', connected:'已连接', failed:'连接失败'}[state];
  const model = $('#model-button-label').textContent || '模型设置';
  const summary = `${model} · ${status}${detail ? ` · ${String(detail).replace(/\s+/g, ' ').slice(0, 180)}` : ''}`;
  $('#model-button').title = summary;
  $('#model-button').setAttribute('aria-label', `模型设置，${summary}`);
}

async function loadSessions() {
  let browserSessions = [];
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) || '[]');
    if (Array.isArray(stored)) browserSessions = stored;
  } catch { /* The file-backed copy remains authoritative. */ }
  try {
    const response = await fetch('/api/sessions', {cache:'no-store'});
    if (!response.ok) throw new Error('对话记录读取失败');
    const stored = await response.json();
    if (Array.isArray(stored.sessions) && stored.sessions.length) {
      sessions = stored.sessions;
      active = sessions.some(item => item.id === stored.active) ? stored.active : sessions[0].id;
    } else if (browserSessions.length) {
      sessions = browserSessions;
      active = sessions[0].id;
      save();
    }
  } catch (error) {
    sessions = browserSessions;
    active = sessions[0]?.id || null;
    console.error(error);
  }
  sessionReady = true;
  render();
}
function save() {
  const payload = JSON.stringify({sessions, active});
  try { localStorage.setItem(storageKey, JSON.stringify(sessions)); } catch { /* File storage is authoritative. */ }
  sessionSaveQueue = sessionSaveQueue.then(async () => {
    const response = await fetch('/api/sessions', {method:'POST',
      headers:{'Content-Type':'application/json','X-Agent-Request':'1'}, body:payload});
    if (!response.ok) throw new Error('对话记录保存失败');
  }).catch(error => {
    console.error(error);
    if (!sessionSaveWarningShown) {
      sessionSaveWarningShown = true;
      alert('对话记录未能写入本机文件，请暂时不要关闭 Agent，并检查数据目录。');
    }
  });
}
function current() { return sessions.find(item => item.id === active); }
function orderedSessions() { return [...sessions].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))); }
function newChat() {
  if (!sessionReady) return;
  const session = {id: crypto.randomUUID(), title: '新对话', permission: 'workspace', messages: []};
  sessions.unshift(session);
  active = session.id;
  save();
  render();
  $('#message').focus();
}
function renameChat(id) {
  const session = sessions.find(item => item.id === id);
  if (!session) return;
  closeSessionMenu();
  editingSessionId = id;
  $('#rename-input').value = session.title;
  $('#rename-dialog').showModal();
  $('#rename-input').focus();
  $('#rename-input').select();
}
function deleteChat(id) {
  const session = sessions.find(item => item.id === id);
  if (!session) return;
  closeSessionMenu();
  deletingSessionId = id;
  $('#delete-dialog-title').textContent = `确定删除“${session.title}”？`;
  $('#delete-dialog').showModal();
}
function togglePinChat(id) {
  const session = sessions.find(item => item.id === id);
  if (!session) return;
  session.pinned = !session.pinned;
  closeSessionMenu();
  save();
  render();
}
function closeSessionMenu() {
  const popover = $('#session-popover');
  popover.hidden = true;
  if (menuAnchor) menuAnchor.setAttribute('aria-expanded', 'false');
  menuAnchor = null;
  menuSessionId = null;
}
function openSessionMenu(id, anchor) {
  const popover = $('#session-popover');
  if (menuSessionId === id && !popover.hidden) { closeSessionMenu(); return; }
  closeSessionMenu();
  const session = sessions.find(item => item.id === id);
  if (!session) return;
  menuSessionId = id;
  menuAnchor = anchor;
  anchor.setAttribute('aria-expanded', 'true');
  $('#pin-action-label').textContent = session.pinned ? '取消置顶' : '置顶';
  popover.hidden = false;
  const rect = anchor.getBoundingClientRect();
  const width = popover.offsetWidth;
  const height = popover.offsetHeight;
  const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
  const below = rect.bottom + 6;
  const top = below + height <= window.innerHeight - 8 ? below : Math.max(8, rect.top - height - 6);
  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;
}
function renderAttachment() {
  const area = $('#attachments');
  area.replaceChildren();
  if (!pendingAttachment) return;
  const chip = document.createElement('span');
  chip.className = 'attachment-chip';
  chip.textContent = pendingAttachment.name;
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.setAttribute('aria-label', '移除附件');
  remove.textContent = '×';
  remove.onclick = () => { pendingAttachment = null; $('#attachment-input').value = ''; renderAttachment(); };
  chip.append(remove);
  area.append(chip);
}
async function uploadAttachment(file) {
  const response = await fetch('/api/upload', {method:'POST',
    headers:{'X-Agent-Request':'1','X-Agent-Filename':encodeURIComponent(file.name)}, body:file});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '文件上传失败');
  return {name:file.name, upload_token:data.upload_token};
}
function render() {
  closeSessionMenu();
  const session = current();
  const permission = ['none','workspace','full'].includes(session?.permission) ? session.permission : 'workspace';
  $('#permission').value = permission;
  $('#permission-description').textContent = ({
    none:'只提供功能位置与操作步骤',
    workspace:'可操控帕朵一号工作区',
    full:'可操控帕朵与本机文件、命令'
  })[permission];
  $('#conversation-title').textContent = session?.title || '新对话';
  $('#sessions').replaceChildren();
  for (const item of orderedSessions()) {
    const row = document.createElement('div');
    row.className = `session-row${item.pinned ? ' pinned' : ''}`;
    const button = document.createElement('button');
    if (item.pinned) {
      const pin = document.createElement('span');
      pin.className = 'pin-icon';
      pin.innerHTML = pinSvg;
      button.append(pin);
    }
    const title = document.createElement('span');
    title.className = 'session-title';
    title.textContent = item.title;
    button.append(title);
    button.title = item.pinned ? `已置顶 · ${item.title}` : item.title;
    button.className = item.id === active ? 'active' : '';
    button.onclick = () => { active = item.id; save(); render(); $('.sidebar').classList.remove('open'); };
    const menu = document.createElement('button');
    menu.className = 'session-menu';
    menu.textContent = '⋯';
    menu.setAttribute('aria-label', `管理对话 ${item.title}`);
    menu.setAttribute('aria-haspopup', 'menu');
    menu.setAttribute('aria-controls', 'session-popover');
    menu.setAttribute('aria-expanded', 'false');
    menu.onclick = event => { event.stopPropagation(); openSessionMenu(item.id, menu); };
    row.append(button, menu);
    $('#sessions').append(row);
  }
  const thread = $('#thread');
  thread.replaceChildren();
  if (!session?.messages.length) {
    const welcome = document.querySelector('#welcome-template')?.content;
    if (welcome) thread.append(welcome.cloneNode(true));
    else thread.innerHTML = welcomeHtml;
    thread.querySelectorAll('[data-prompt]').forEach(button => button.onclick = () => send(button.dataset.prompt));
    return;
  }
  for (const message of session.messages) {
    const node = document.createElement('div');
    node.className = `message ${message.role}`;
    if (message.role === 'assistant') {
      const byline = document.createElement('div');
      byline.className = 'byline';
      byline.innerHTML = '<img src="/pardo.jpg" alt="" class="byline-avatar">帕朵 Agent';
      node.append(byline);
    }
    const content = document.createElement('div');
    content.textContent = message.content;
    node.append(content);
    if (message.incomplete) {
      const status = document.createElement('div');
      status.className = 'task-incomplete';
      status.textContent = '任务未完成';
      node.append(status);
    }
    if (Array.isArray(message.steps) && message.steps.length) {
      const details = document.createElement('details');
      details.className = 'operation-steps';
      const summary = document.createElement('summary');
      summary.textContent = `操作过程 · ${message.steps.length} 步`;
      details.append(summary);
      const list = document.createElement('ol');
      for (const step of message.steps) {
        const item = document.createElement('li');
        item.textContent = `${toolNames[step.tool] || step.tool}：${String(step.reply || '已执行').slice(0, 240)}`;
        list.append(item);
      }
      details.append(list);
      node.append(details);
    }
    if (message.tool && message.tool !== 'chat') {
      const label = document.createElement('span');
      label.className = 'tool-label';
      label.textContent = `已调用 · ${toolNames[message.tool] || message.tool}`;
      node.append(label);
    }
    thread.append(node);
  }
  $('.thread-wrap').scrollTop = $('.thread-wrap').scrollHeight;
}
const toolNames = {archives:'知识库列表', create_archive:'新建知识库', open_archive:'打开知识库', search:'知识库检索', knowledge_chat:'知识库问答', projects:'小说生成项目', create_project:'新建生成项目', appearance:'外观设置', reader:'阅读模式', ui_command:'窗口操作', import_file:'文件导入', image_chat:'图片对话', pardo_api:'帕朵功能', computer:'计算机操作', read_file:'读取文件', write_file:'写入文件', chat:'对话'};
const welcomeHtml = `<section class="welcome"><div class="welcome-mark"><img src="/pardo.jpg" alt="帕朵一号"></div><h1>今天想做什么？</h1><p>直接描述任务，我会调用帕朵一号的功能和本机工具完成工作。</p><div class="suggestions"><button data-prompt="列出我的知识库">列出知识库</button><button data-prompt="查看小说生成项目">查看生成项目</button><button data-prompt="改写指定章节">改写章节</button><button data-prompt="调整外观">调整外观</button></div></section>`;

async function refreshStatus() {
  try {
    const response = await fetch('/api/status');
    const data = await response.json();
    const status = $('#connection');
    status.textContent = data.connected ? '帕朵服务运行中' : '帕朵服务未连接';
    status.title = '已连接帕朵一号原窗口；阅读指令会在该窗口切换页面';
    status.className = `connection ${data.connected ? 'online' : 'offline'}`;
    pardoUrl = data.pardo_url || '';
    pardoTheme = ['paper', 'ocean', 'ink'].includes(data.theme) ? data.theme : 'paper';
    if (!$('#appearance').open) applyPreferences();
    await loadModel();
  } catch {
    $('#connection').textContent = '连接失败';
    $('#connection').className = 'connection offline';
  }
}

async function syncPardoTheme() {
  if ($('#appearance').open || appearanceSettings.theme !== 'pardo') return;
  try {
    const response = await fetch('/api/status');
    const data = await response.json();
    if (data.connected && ['paper', 'ocean', 'ink'].includes(data.theme) && data.theme !== pardoTheme) {
      pardoTheme = data.theme;
      applyPreferences();
    }
  } catch { /* The next refresh will retry. */ }
}

async function loadModel() {
  const response = await fetch('/api/model');
  const model = await response.json();
  if (!response.ok) throw new Error(model.error || '模型配置读取失败');
  const provider = $('#provider');
  providerConfigs = model.providers || {};
  providerLabels = model.provider_labels || {};
  channelResults = {};
  renderProviderOptions(model.provider || '');
  $('#base-url').value = model.base_url || '';
  $('#chat-model').value = model.chat_model || '';
  $('#api-key').value = '';
  $('#key-state').textContent = model.has_key ? '已保存 API Key，留空可保留' : '尚未保存 API Key。本地模型可留空。';
  $('#config-source').textContent = model.config_source ? `配置位置：${model.config_source}` : '';
  $('#config-source').title = model.config_source || '';
  $('#model-button-label').textContent = model.chat_model || '模型设置';
  const identity = `${model.provider || ''}|${model.base_url || ''}|${model.chat_model || ''}`;
  if (identity !== activeModelIdentity) {
    activeModelIdentity = identity;
    setModelHealth('pending', '尚未测试模型连接');
  }
  $('#channel-status').textContent = '选择渠道后可读取其模型列表。';
  $('#channel-status').className = 'scan-status';
  renderModelOptions();
  resetApiTest();
}

function currentModelConfig() {
  return {provider:$('#provider').value, base_url:$('#base-url').value.trim(),
    chat_model:$('#chat-model').value.trim(), api_key:$('#api-key').value.trim()};
}

function renderProviderOptions(selected = $('#provider').value) {
  const provider = $('#provider');
  provider.replaceChildren();
  for (const [name, config] of Object.entries(providerConfigs)) {
    const result = channelResults[name];
    const state = result ? (result.ok ? `可读取 ${result.model_count ?? result.models?.length ?? 0} 个模型` : '模型列表不可用')
      : (config.has_key || name === 'lmstudio' || (name === selected && $('#api-key').value.trim()) ? '待检测' : '未配置密钥');
    provider.add(new Option(`${providerLabels[name] || name} · ${state}`, name));
  }
  provider.value = selected;
}

function renderModelOptions() {
  const select = $('#model-options');
  const result = channelResults[$('#provider').value];
  const models = Array.isArray(result?.models) ? result.models.filter(name => typeof name === 'string') : [];
  select.replaceChildren(new Option(models.length ? '选择检测到的模型' : '暂无可选模型', ''));
  for (const name of models) select.add(new Option(name, name));
  select.value = models.includes($('#chat-model').value.trim()) ? $('#chat-model').value.trim() : '';
  select.disabled = !models.length;
  const status = $('#model-list-status');
  status.className = `scan-status ${result ? (result.ok ? 'ok' : 'error') : ''}`;
  const currentName = $('#chat-model').value.trim();
  status.textContent = result ? (result.ok
    ? `已读取 ${result.model_count ?? models.length} 个模型。选中后会填入模型名称。${currentName && !models.includes(currentName) ? '当前模型不在列表中，仍可保留作为自定义模型。' : ''}`
    : `模型列表读取失败：${result.error_label || result.error_text || '渠道没有返回模型列表'}。可手动填写模型名称。`)
    : '也可以直接填写自定义模型名称。';
}

async function requestModelList(config) {
  const response = await fetch('/api/models', {method:'POST',
    headers:{'Content-Type':'application/json','X-Agent-Request':'1'}, body:JSON.stringify(config)});
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '读取模型失败');
  return result;
}

async function fetchModels() {
  const button = $('#fetch-models');
  const name = $('#provider').value;
  const config = currentModelConfig();
  button.disabled = true;
  $('#model-list-status').className = 'scan-status busy';
  $('#model-list-status').textContent = '正在读取模型列表…';
  try {
    channelResults[name] = await requestModelList(config);
  } catch (error) {
    channelResults[name] = {ok:false, error_text:error.message};
  } finally {
    button.disabled = false;
    renderProviderOptions();
    renderModelOptions();
  }
}

async function scanChannels() {
  const button = $('#scan-channels');
  const selected = $('#provider').value;
  const selectedConfig = currentModelConfig();
  button.disabled = true;
  const status = $('#channel-status');
  status.className = 'scan-status busy';
  status.textContent = '正在检测各渠道的模型列表…';
  const entries = Object.entries(providerConfigs);
  await Promise.all(entries.map(async ([name, config]) => {
    try {
      channelResults[name] = await requestModelList(name === selected ? selectedConfig :
        {provider:name, base_url:config.base_url, chat_model:config.chat_model, api_key:''});
    } catch (error) {
      channelResults[name] = {ok:false, error_text:error.message};
    }
    renderProviderOptions();
    renderModelOptions();
  }));
  const available = entries.filter(([name]) => channelResults[name]?.ok).length;
  status.className = `scan-status ${available ? 'ok' : 'error'}`;
  status.textContent = `检测完成：${available}/${entries.length} 个渠道可读取模型列表。模型列表不可用的渠道仍可手动填写模型并测试连接。`;
  button.disabled = false;
}

function resetApiTest() {
  const status = $('#api-test-status');
  status.className = 'api-test-status';
  status.textContent = '可先测试当前填写的配置，保存前也能检测。';
}

async function testModelConnection() {
  const button = $('#test-model');
  const status = $('#api-test-status');
  button.disabled = true;
  status.className = 'api-test-status busy';
  status.textContent = '正在检测渠道、密钥和模型连通性…';
  setModelHealth('pending', '正在测试 API 连通性');
  const testedConfig = currentModelConfig();
  try {
    const data = testedConfig;
    const response = await fetch('/api/test-model', {method:'POST',
      headers:{'Content-Type':'application/json','X-Agent-Request':'1'}, body:JSON.stringify(data)});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '检测请求失败');
    status.className = `api-test-status ${result.ok ? 'ok' : 'error'}`;
    status.textContent = `${result.ok ? '连接成功' : '连接失败'}\n${result.summary || result.error_text || ''}`;
    const testedIdentity = `${data.provider}|${data.base_url}|${data.chat_model}`;
    if (testedIdentity === activeModelIdentity) {
      setModelHealth(result.ok ? 'connected' : 'failed', result.ok
        ? `${data.provider} · ${data.chat_model} 测试通过`
        : result.error_label || result.error_text || 'API 测试未通过');
    } else {
      setModelHealth('pending', `候选配置${result.ok ? '测试通过' : '测试失败'}，保存后再检测当前模型`);
    }
    if (Array.isArray(result.models)) {
      channelResults[data.provider] = result;
      renderProviderOptions();
      renderModelOptions();
    }
  } catch (error) {
    status.className = 'api-test-status error';
    status.textContent = `检测失败：${error.message}`;
    const identity = `${testedConfig.provider}|${testedConfig.base_url}|${testedConfig.chat_model}`;
    setModelHealth(identity === activeModelIdentity ? 'failed' : 'pending',
      identity === activeModelIdentity ? error.message : '候选配置测试失败，当前模型仍待检测');
  } finally {
    button.disabled = false;
  }
}

async function send(value) {
  if (!sessionReady) return;
  const attachment = pendingAttachment;
  const message = (value ?? $('#message').value).trim() || (attachment ? '请处理这个附件' : '');
  if (!message || busy) return;
  if (!current()) newChat();
  const session = current();
  const permission = ['none','workspace','full'].includes(session.permission) ? session.permission : 'workspace';
  const history = session.messages.filter(item => item.role === 'user' || item.role === 'assistant').slice(-40)
    .map(item => ({role: item.role, content: item.content}));
  session.messages.push({role: 'user', content: attachment ? `${message}\n📎 ${attachment.name}` : message});
  if (session.title === '新对话') session.title = message.slice(0, 28);
  $('#message').value = '';
  fitComposerText();
  busy = true;
  $('#send').disabled = true;
  $('#attach-button').disabled = true;
  $('#permission').disabled = true;
  save();
  render();
  activity.hidden = false;
  activity.textContent = '正在读取帕朵状态并处理任务…';
  await pollActivity();
  const activityTimer = setInterval(pollActivity, 500);
  let requestStarted = false;
  let responseSucceeded = false;
  try {
    const file = attachment ? (permission === 'none' ? {name:attachment.name} : await uploadAttachment(attachment)) : null;
    requestStarted = true;
    const response = await fetch('/api/ask', {method:'POST', headers:{'Content-Type':'application/json','X-Agent-Request':'1'},
      body:JSON.stringify({message, history, attachment:file, permission})});
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '操作失败');
    responseSucceeded = true;
    if (typeof data.reply === 'string' && data.reply.trim()) {
      setModelHealth('connected', `对话正常回复 · ${$('#model-button-label').textContent}`);
    }
    session.messages.push({role:'assistant', content:data.reply, tool:data.tool, workspace:data.workspace,
      steps:data.steps, incomplete:Boolean(data.incomplete)});
    if (data.open_reader) {
      if (!window.pywebview?.api?.open_reader) throw new Error('阅读窗口仅在桌面应用中可用');
      await window.pywebview.api.open_reader();
    }
    if (data.preferences) {
      await saveAppearance({...appearanceSettings, ...data.preferences});
    }
    if (data.open_appearance) openAppearance();
    if (data.archives || data.archive_id || data.tool === 'pardo_api' || data.steps?.length) await refreshStatus();
  } catch (error) {
    if (requestStarted && !responseSucceeded) setModelHealth('failed', error.message);
    session.messages.push({role:'assistant', content:error.message});
  } finally {
    clearInterval(activityTimer);
    activity.hidden = true;
    pendingAttachment = null;
    $('#attachment-input').value = '';
    renderAttachment();
    busy = false;
    $('#send').disabled = false;
    $('#attach-button').disabled = false;
    $('#permission').disabled = false;
    save();
    render();
    $('#message').focus();
  }
}

function normalizeAppearance(settings = {}) {
  const oldTheme = settings.theme === 'light' ? 'paper' : settings.theme === 'dark' ? 'ink' : settings.theme;
  return {
    theme: ['pardo', 'paper', 'ocean', 'ink', 'system'].includes(oldTheme) ? oldTheme : 'pardo',
    'font-size': ['normal', 'large'].includes(settings['font-size']) ? settings['font-size'] : 'normal',
    density: ['comfortable', 'compact'].includes(settings.density) ? settings.density : 'comfortable'
  };
}

function applyPreferences(settings = appearanceSettings) {
  const theme = normalizeAppearance(settings).theme;
  $('#theme').value = theme;
  document.documentElement.dataset.theme = theme === 'pardo' ? pardoTheme : theme;
  for (const [key, fallback] of [['font-size','normal'], ['density','comfortable']]) {
    const value = settings[key] || fallback;
    $(`#${key}`).value = value;
    document.documentElement.dataset[key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
  }
}

function appearanceForm() {
  return {theme:$('#theme').value, 'font-size':$('#font-size').value, density:$('#density').value};
}

async function saveAppearance(settings) {
  const response = await fetch('/api/appearance', {method:'POST',
    headers:{'Content-Type':'application/json','X-Agent-Request':'1'},
    body:JSON.stringify(normalizeAppearance(settings))});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '外观设置保存失败');
  appearanceSettings = normalizeAppearance(data.settings);
  try { localStorage.setItem(preferencesKey, JSON.stringify(appearanceSettings)); } catch { /* File save remains authoritative. */ }
  applyPreferences();
}

function legacyAppearance() {
  try { return JSON.parse(localStorage.getItem(preferencesKey) || '{}'); }
  catch { return {}; }
}

async function loadAppearance() {
  try {
    const response = await fetch('/api/appearance');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '外观设置读取失败');
    if (data.saved) {
      appearanceSettings = normalizeAppearance(data.settings);
    } else {
      const previous = legacyAppearance();
      appearanceSettings = normalizeAppearance(previous);
      if (Object.keys(previous).length) await saveAppearance(appearanceSettings);
    }
  } catch {
    appearanceSettings = normalizeAppearance(legacyAppearance());
  }
  applyPreferences();
}

function openAppearance() {
  applyPreferences();
  $('#appearance-status').textContent = '';
  $('#appearance').showModal();
}
$('#composer').onsubmit = event => { event.preventDefault(); send(); };
$('#message').onkeydown = event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send(); } };
const composerResize = $('#composer-resize');
const messageInput = $('#message');
function setComposerHeight(height) {
  messageInput.style.height = `${Math.max(44, Math.min(height, window.innerHeight - 190))}px`;
}
function fitComposerText() {
  const current = messageInput.getBoundingClientRect().height;
  if (!messageInput.dataset.userResized) messageInput.style.height = '44px';
  setComposerHeight(Math.max(messageInput.dataset.userResized ? current : 44, messageInput.scrollHeight));
}
messageInput.addEventListener('input', fitComposerText);
composerResize.onpointerdown = event => {
  if (event.button !== 0) return;
  event.preventDefault();
  messageInput.dataset.userResized = 'true';
  composerResize.setPointerCapture(event.pointerId);
  const originY = event.clientY;
  const originHeight = messageInput.getBoundingClientRect().height;
  composerResize.onpointermove = move => setComposerHeight(originHeight + originY - move.clientY);
  composerResize.onpointerup = composerResize.onpointercancel = () => {
    composerResize.onpointermove = null;
    composerResize.onpointerup = composerResize.onpointercancel = null;
  };
};
composerResize.onkeydown = event => {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  event.preventDefault();
  messageInput.dataset.userResized = 'true';
  setComposerHeight(messageInput.getBoundingClientRect().height + (event.key === 'ArrowUp' ? 20 : -20));
};
$('#new-chat').onclick = newChat;
$('#menu-pin').onclick = () => { if (menuSessionId) togglePinChat(menuSessionId); };
$('#menu-rename').onclick = () => { if (menuSessionId) renameChat(menuSessionId); };
$('#menu-delete').onclick = () => { if (menuSessionId) deleteChat(menuSessionId); };
document.addEventListener('click', event => {
  if (!$('#session-popover').hidden && !$('#session-popover').contains(event.target) && !menuAnchor?.contains(event.target)) {
    closeSessionMenu();
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('#session-popover').hidden) {
    event.preventDefault();
    const anchor = menuAnchor;
    closeSessionMenu();
    anchor?.focus();
  }
});
window.addEventListener('resize', closeSessionMenu);
$('#sessions').addEventListener('scroll', closeSessionMenu);
$('#rename-form').onsubmit = event => {
  event.preventDefault();
  const session = sessions.find(item => item.id === editingSessionId);
  const name = $('#rename-input').value.trim();
  if (!session || !name) return;
  session.title = name.slice(0, 80);
  save();
  $('#rename-dialog').close();
  render();
};
$('#rename-close').onclick = $('#rename-cancel').onclick = () => $('#rename-dialog').close();
$('#rename-dialog').onclose = () => { editingSessionId = null; };
$('#delete-confirm').onclick = () => {
  if (!deletingSessionId) return;
  sessions = sessions.filter(item => item.id !== deletingSessionId);
  if (active === deletingSessionId) active = orderedSessions()[0]?.id || null;
  save();
  $('#delete-dialog').close();
  render();
};
$('#delete-close').onclick = $('#delete-cancel').onclick = () => $('#delete-dialog').close();
$('#delete-dialog').onclose = () => { deletingSessionId = null; };
$('#permission').onchange = event => {
  if (!sessionReady) return;
  const permission = event.target.value;
  if (!current()) newChat();
  current().permission = permission;
  save();
  render();
};
$('#attach-button').onclick = () => $('#attachment-input').click();
$('#attachment-input').onchange = event => {
  const file = event.target.files[0];
  if (!file) return;
  if (/\.(png|jpe?g|webp|gif)$/i.test(file.name) && file.size > 6_000_000) {
    alert('图片不能超过 6 MB，这是帕朵模型接口的限制'); event.target.value = ''; return;
  }
  if (file.size > 128_000_000) {
    alert('文件超过当前导入流程的 128 MB 处理上限'); event.target.value = ''; return;
  }
  pendingAttachment = file;
  renderAttachment();
};
$('#refresh').onclick = refreshStatus;
$('#appearance-button').onclick = openAppearance;
$('#model-button').onclick = async () => { try { await loadModel(); $('#model-dialog').showModal(); } catch (error) { alert(error.message); } };
$('#model-close').onclick = () => $('#model-dialog').close();
$('#test-model').onclick = testModelConnection;
$('#scan-channels').onclick = scanChannels;
$('#fetch-models').onclick = fetchModels;
$('#model-options').onchange = () => {
  if ($('#model-options').value) $('#chat-model').value = $('#model-options').value;
  renderModelOptions();
  resetApiTest();
};
for (const field of ['provider','base-url','chat-model','api-key']) {
  $(`#${field}`).addEventListener('input', resetApiTest);
}
for (const field of ['base-url','api-key']) {
  $(`#${field}`).addEventListener('input', () => {
    delete channelResults[$('#provider').value];
    renderProviderOptions();
    renderModelOptions();
  });
}
$('#chat-model').addEventListener('input', renderModelOptions);
$('#provider').onchange = () => {
  const config = providerConfigs[$('#provider').value] || {};
  $('#base-url').value = config.base_url || '';
  $('#chat-model').value = config.chat_model || '';
  $('#api-key').value = '';
  $('#key-state').textContent = config.has_key ? '已保存 API Key，留空可保留' : '尚未保存 API Key。本地模型可留空。';
  renderModelOptions();
};
$('#model-form').onsubmit = async event => {
  event.preventDefault();
  const data = {provider:$('#provider').value, base_url:$('#base-url').value.trim(),
    chat_model:$('#chat-model').value.trim(), api_key:$('#api-key').value.trim()};
  const response = await fetch('/api/model', {method:'POST',headers:{'Content-Type':'application/json','X-Agent-Request':'1'},body:JSON.stringify(data)});
  const result = await response.json();
  if (!response.ok) return alert(result.error || '保存失败');
  $('#model-dialog').close();
  setModelHealth('pending', '模型配置已保存，等待测试或对话回复');
  await loadModel();
};
$('#appearance-close').onclick = () => $('#appearance').close();
$('#appearance').onclose = () => applyPreferences();
$('#appearance-save').onclick = async () => {
  const button = $('#appearance-save');
  button.disabled = true;
  $('#appearance-status').textContent = '正在保存…';
  try {
    await saveAppearance(appearanceForm());
    $('#appearance-status').textContent = '已保存到本机，下次打开仍会使用此设置。';
  } catch (error) {
    $('#appearance-status').textContent = `保存失败：${error.message}`;
  } finally {
    button.disabled = false;
  }
};
$('#mobile-menu').onclick = () => $('.sidebar').classList.toggle('open');
for (const key of ['theme','font-size','density']) {
  $(`#${key}`).onchange = () => {
    applyPreferences(appearanceForm());
    $('#appearance-status').textContent = '尚未保存';
  };
}
applyPreferences();
loadSessions();
refreshStatus();
loadAppearance();
setInterval(syncPardoTheme, 20000);

// Agent configuration: editable prompts, layered rules, bounded retries, snapshots.
const agentConfigButton = document.createElement('button');
agentConfigButton.type = 'button';
agentConfigButton.id = 'agent-config-button';
agentConfigButton.textContent = 'Agent 管理';
document.querySelector('.side-bottom').append(agentConfigButton);
const agentConfigDialog = document.createElement('dialog');
agentConfigDialog.id = 'agent-config-dialog';
agentConfigDialog.setAttribute('aria-labelledby', 'agent-config-title');
agentConfigDialog.innerHTML = `<div class="agent-config-head"><div><h2 id="agent-config-title">Agent 管理</h2><p>配置保存后，下次调用生效</p></div><button type="button" id="agent-config-close" aria-label="关闭">×</button></div>
  <div class="agent-config-tabs" role="tablist" aria-label="Agent 配置分类"><button type="button" id="agent-tab-prompts" role="tab" aria-selected="true" aria-controls="agent-panel-prompts">提示词</button><button type="button" id="agent-tab-runtime" role="tab" aria-selected="false" aria-controls="agent-panel-runtime">运行与快照</button></div>
  <div class="agent-config-body">
    <section id="agent-panel-prompts" class="agent-config-panel" role="tabpanel" aria-labelledby="agent-tab-prompts">
      <div class="agent-field-head"><label for="agent-system-prompt">主提示词</label><span>工作区内 / 完全操控共用</span></div>
      <textarea id="agent-system-prompt" spellcheck="false"></textarea>
      <div class="agent-field-head"><label for="agent-rules">附加规则</label><span>可留空</span></div>
      <p class="agent-field-help">独立文件保存；Agent 规划任务时，每轮与主提示词合并发送。无权限指引和附件直接处理不使用。</p>
      <textarea id="agent-rules" spellcheck="false" placeholder="例如：完成任务前核对实际结果。"></textarea>
      <details class="agent-guide-details"><summary>无权限模式提示词</summary><p class="agent-field-help">只用于生成手动操作指引。</p><label class="agent-sr-only" for="agent-guide-prompt">无权限模式提示词</label><textarea id="agent-guide-prompt" spellcheck="false"></textarea></details>
    </section>
    <section id="agent-panel-runtime" class="agent-config-panel" role="tabpanel" aria-labelledby="agent-tab-runtime" hidden>
      <div class="agent-config-card"><h3>模型重试</h3><p class="agent-field-help">暂时性连接或服务错误才会重试，最多两次。</p><div class="agent-retry-row"><label><input id="agent-auto-retry" type="checkbox"> 自动重试</label><label>最多重试<select id="agent-retry-max"><option value="0">0 次</option><option value="1">1 次</option><option value="2">2 次</option></select></label></div></div>
      <div class="agent-config-card"><h3>配置快照</h3><p class="agent-field-help">保存和恢复前会自动备份当前配置。</p><div class="agent-snapshot-row"><select id="agent-snapshots" aria-label="历史快照"><option value="">暂无快照</option></select><button type="button" id="agent-snapshot-restore">恢复所选</button><button type="button" id="agent-snapshot-create">创建快照</button></div></div>
      <p id="agent-config-path" class="agent-config-path"></p>
    </section>
  </div>
  <div class="agent-config-footer"><p id="agent-config-status" role="status" aria-live="polite"></p><div class="agent-config-actions"><button type="button" id="agent-config-refresh">重新读取</button><button type="button" id="agent-config-save">保存配置</button></div></div>`;
document.body.append(agentConfigDialog);
function showAgentConfigTab(name) {
  for (const tab of ['prompts', 'runtime']) {
    const selected = tab === name;
    $(`#agent-tab-${tab}`).setAttribute('aria-selected', String(selected));
    $(`#agent-panel-${tab}`).hidden = !selected;
  }
}
$('#agent-tab-prompts').onclick = () => showAgentConfigTab('prompts');
$('#agent-tab-runtime').onclick = () => showAgentConfigTab('runtime');
let agentConfigRevision = '';
function fillAgentConfig(data) {
  $('#agent-system-prompt').value = data.system_prompt;
  $('#agent-guide-prompt').value = data.guide_prompt;
  $('#agent-rules').value = data.rules;
  $('#agent-auto-retry').checked = data.tuning.auto_retry;
  $('#agent-retry-max').value = String(data.tuning.retry_max);
  agentConfigRevision = data.revision;
  $('#agent-config-path').textContent = `配置目录：${data.paths.system.replace(/\\agent-system-prompt\.txt$/i, '')}`;
  const snapshots = $('#agent-snapshots');
  snapshots.replaceChildren();
  for (const snapshot of data.snapshots) {
    const option = document.createElement('option');
    option.value = snapshot.id;
    option.textContent = new Date(snapshot.created_at * 1000).toLocaleString('zh-CN');
    snapshots.append(option);
  }
  if (!data.snapshots.length) snapshots.add(new Option('暂无快照', ''));
}
async function agentConfigRequest(method, payload) {
  const response = await fetch('/api/agent-config', {method, headers: method === 'POST' ? {'Content-Type':'application/json','X-Agent-Request':'1'} : {},
    body: payload ? JSON.stringify(payload) : undefined});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Agent 配置操作失败');
  return data;
}
async function loadAgentConfig() {
  try {
    fillAgentConfig(await agentConfigRequest('GET'));
    $('#agent-config-status').textContent = '已读取当前配置';
  } catch (error) { $('#agent-config-status').textContent = error.message; }
}
agentConfigButton.onclick = () => { agentConfigDialog.showModal(); loadAgentConfig(); };
$('#agent-config-close').onclick = () => agentConfigDialog.close();
$('#agent-config-refresh').onclick = loadAgentConfig;
$('#agent-config-save').onclick = async () => {
  try {
    const data = await agentConfigRequest('POST', {action:'save', revision:agentConfigRevision,
      system_prompt:$('#agent-system-prompt').value, guide_prompt:$('#agent-guide-prompt').value,
      rules:$('#agent-rules').value,
      tuning:{auto_retry:$('#agent-auto-retry').checked, retry_max:Number($('#agent-retry-max').value)}});
    fillAgentConfig(data);
    $('#agent-config-status').textContent = '已保存；下一次模型调用生效，保存前的配置已备份';
  } catch (error) { $('#agent-config-status').textContent = error.message; }
};
$('#agent-snapshot-create').onclick = async () => {
  try {
    fillAgentConfig(await agentConfigRequest('POST', {action:'snapshot', revision:agentConfigRevision}));
    $('#agent-config-status').textContent = '已创建当前配置快照';
  } catch (error) { $('#agent-config-status').textContent = error.message; }
};
$('#agent-snapshot-restore').onclick = async () => {
  const snapshotId = $('#agent-snapshots').value;
  if (!snapshotId) return;
  try {
    fillAgentConfig(await agentConfigRequest('POST', {action:'restore', revision:agentConfigRevision, snapshot_id:snapshotId}));
    $('#agent-config-status').textContent = '已恢复快照；恢复前的配置也已备份';
  } catch (error) { $('#agent-config-status').textContent = error.message; }
};

function setupDesktopTitlebar() {
  if (!window.pywebview?.api?.window_minimize || document.getElementById('desktop-titlebar')) return;
  const bar = document.createElement('div');
  bar.id = 'desktop-titlebar';
  bar.className = 'desktop-titlebar';
  bar.innerHTML = `<div class="desktop-titlebar-drag pywebview-drag-region"><img src="/pardo.jpg" alt=""><span>帕朵 Agent</span></div><div class="desktop-window-actions"><button type="button" data-action="minimize" aria-label="最小化" title="最小化">−</button><button type="button" data-action="maximize" aria-label="最大化" title="最大化">□</button><button type="button" data-action="close" aria-label="关闭" title="关闭">×</button></div>`;
  document.body.prepend(bar);
  document.body.classList.add('desktop-frameless');
  for (const edge of ['left','right','top','bottom','top-left','top-right','bottom-left','bottom-right']) {
    const grip = document.createElement('div');
    grip.className = 'desktop-resize-edge';
    grip.dataset.edge = edge;
    grip.setAttribute('aria-hidden', 'true');
    grip.onpointerdown = event => {
      if (event.button !== 0) return;
      event.preventDefault();
      grip.setPointerCapture(event.pointerId);
      const originX = event.screenX;
      const originY = event.screenY;
      let sequence = 0;
      const ready = window.pywebview.api.window_begin_resize(edge);
      grip.onpointermove = move => {
        const current = ++sequence;
        ready.then(ok => { if (ok) window.pywebview.api.window_resize_by(move.screenX - originX, move.screenY - originY, current); });
      };
      grip.onpointerup = grip.onpointercancel = () => {
        grip.onpointermove = null;
        grip.onpointerup = grip.onpointercancel = null;
      };
    };
    document.body.append(grip);
  }
  bar.querySelector('[data-action="minimize"]').onclick = () => window.pywebview.api.window_minimize();
  const maximize = bar.querySelector('[data-action="maximize"]');
  const toggleMaximize = async () => {
    const maximized = await window.pywebview.api.window_toggle_maximize();
    maximize.textContent = maximized ? '❐' : '□';
    maximize.setAttribute('aria-label', maximized ? '还原' : '最大化');
    maximize.title = maximized ? '还原' : '最大化';
    document.body.classList.toggle('desktop-maximized', maximized);
  };
  maximize.onclick = toggleMaximize;
  bar.querySelector('.desktop-titlebar-drag').ondblclick = toggleMaximize;
  bar.querySelector('[data-action="close"]').onclick = async () => {
    await sessionSaveQueue;
    await window.pywebview.api.window_close();
  };
}
if (window.pywebview?.api) setupDesktopTitlebar();
else window.addEventListener('pywebviewready', setupDesktopTitlebar, {once: true});
