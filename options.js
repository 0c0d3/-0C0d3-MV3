const api = browser;

const $ = (id) => document.getElementById(id);

function setMsg(text, kind = '') {
  const el = $('msg');
  el.textContent = text || '';
  el.className = 'small ' + (kind || '');
}

function fmtDate(ts) {
  if (!ts) return 'Nunca';
  try { return new Date(ts).toLocaleString(); } catch (e) { return String(ts); }
}

function parseSubs(text) {
  return text.split('\n').map(s => s.trim()).filter(Boolean).map(url => ({ url, enabled: true }));
}

function subsToText(subs) {
  return (subs || []).filter(s => s && s.url && s.enabled !== false).map(s => s.url).join('\n');
}

async function load() {
  setMsg('Cargando...');
  const res = await api.runtime.sendMessage({ type: 'getStatus' });
  if (!res || !res.ok) {
    setMsg('Error cargando estado: ' + (res?.error || 'desconocido'), 'err');
    return;
  }
  const cfg = res.config || {};
  const st = res.status || {};
  $('enabled').checked = cfg.enabled !== false;
  $('customSubs').value = subsToText(cfg.customSubscriptions || []);
  $('userRules').value = cfg.userRules || '';

  const ls = st.lastStatus || {};
  $('status').textContent =
    `Última actualización: ${fmtDate(st.lastUpdated)} | Reglas activas: ${st.appliedRules || 0} | Dominios: ${st.totalDomains || 0} | Reglas URL: ${st.totalUrlRules || 0} | Listas: ${st.totalLists || 0}` +
    (ls.failedLists ? ` | Fallidas última actualización: ${ls.failedLists}` : '') +
    ` | Filtro YouTube: ${st.youtubeFilter ? 'activo' : 'inactivo'}` +
    (st.lastError ? ` | Error: ${st.lastError}` : '');
  $('statusPill').textContent = st.updating ? 'Actualizando...' : (cfg.enabled !== false ? 'Activo' : 'Deshabilitado');
  $('statusPill').className = 'pill';

  const tbody = $('builtin');
  tbody.innerHTML = '';
  (res.defaults || []).forEach((url, i) => {
    const tr = document.createElement('tr');
    const td1 = document.createElement('td'); td1.textContent = String(i + 1);
    const td2 = document.createElement('td'); td2.textContent = url;
    tr.append(td1, td2); tbody.appendChild(tr);
  });
  setMsg('');
}

async function save() {
  setMsg('Guardando...');
  const config = {
    enabled: $('enabled').checked,
    customSubscriptions: parseSubs($('customSubs').value),
    userRules: $('userRules').value || ''
  };
  const res = await api.runtime.sendMessage({ type: 'saveConfig', config });
  if (!res || !res.ok) {
    setMsg('Error guardando: ' + (res?.error || 'desconocido'), 'err');
    return;
  }
  setMsg('Guardado. Si cambiaste listas/reglas, pulsá "Actualizar listas ahora".', 'ok');
  await load();
}

async function updateNow() {
  setMsg('Actualizando listas...');
  $('statusPill').textContent = 'Actualizando...';
  // save first
  const config = {
    enabled: $('enabled').checked,
    customSubscriptions: parseSubs($('customSubs').value),
    userRules: $('userRules').value || ''
  };
  await api.runtime.sendMessage({ type: 'saveConfig', config });
  const res = await api.runtime.sendMessage({ type: 'updateNow' });
  if (!res || !res.ok) {
    setMsg('Error actualizando: ' + (res?.error || 'desconocido'), 'err');
  } else {
    setMsg('Actualización completada.', 'ok');
  }
  await load();
}

$('save').addEventListener('click', () => { save().catch(e => setMsg(String(e), 'err')); });
$('refresh').addEventListener('click', () => { load().catch(e => setMsg(String(e), 'err')); });
$('updateNow').addEventListener('click', () => { updateNow().catch(e => setMsg(String(e), 'err')); });

load().catch(e => setMsg(String(e), 'err'));
