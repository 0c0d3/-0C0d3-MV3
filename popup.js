const api = browser;
const $ = (id) => document.getElementById(id);

async function refresh() {
  try {
    const res = await api.runtime.sendMessage({ type: 'getStatus' });
    if (!res || !res.ok) { $('status').textContent = 'Error: ' + (res?.error || 'sin respuesta'); return; }
    const st = res.status || {};
    $('status').textContent = `Activo: ${res.config?.enabled !== false ? 'sí' : 'no'}\nReglas activas: ${st.appliedRules || 0}\nListas: ${st.totalLists || 0}\nDominios analizados: ${st.totalDomains || 0}\nFiltro YouTube: ${st.youtubeFilter ? 'sí' : 'no'}\nÚltima actualización: ${st.lastUpdated ? new Date(st.lastUpdated).toLocaleString() : 'nunca'}`;
  } catch (e) {
    $('status').textContent = 'Error: ' + e;
  }
}

$('open').addEventListener('click', async () => {
  try { await api.runtime.openOptionsPage(); window.close(); } catch (e) { $('status').textContent = 'Error: ' + e; }
});

$('update').addEventListener('click', async () => {
  $('status').textContent = 'Actualizando...';
  try {
    const res = await api.runtime.sendMessage({ type: 'updateNow' });
    $('status').textContent = res && res.ok ? 'Actualizado.' : ('Error: ' + (res?.error || 'desconocido'));
  } catch (e) {
    $('status').textContent = 'Error: ' + e;
  }
  await refresh();
});

refresh();
