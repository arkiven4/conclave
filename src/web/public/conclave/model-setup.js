import { api, errorText } from './api.js';

export async function saveModelEndpoint(host, onCheck) {
  const path = `api/model-endpoints/${encodeURIComponent(host.id)}`;
  const recovery = host.apiKey ? 'Check the API key and try again.' : 'Check the address and try again.';
  let checking = false;
  try {
    let saved = await api('api/model-endpoints', { method: 'POST', body: host });
    if (saved.json?.errorCode === 'ALREADY_EXISTS') {
      saved = await api(path, { method: 'PUT', body: host });
    }
    if (!saved.ok || saved.json?.success === false) {
      return { err: `${errorText(saved, 'Could not save the endpoint.')} ${recovery}` };
    }
    checking = true;
    onCheck();
    const result = await api(`${path}/discover-models`, { method: 'POST', body: {} });
    const models = result.json?.data?.models;
    if (!result.ok || result.json?.success === false || !Array.isArray(models)) {
      return { err: `Saved. ${errorText(result, 'Could not read the model list.')} ${recovery}` };
    }
    const count = models.length;
    if (!count)
      return { ok: 'Saved. No eligible models found. Check which models the provider makes available.', count };
    return {
      ok: `${host.apiKey ? 'Key works' : 'Server reachable'}, ${count} model${count === 1 ? '' : 's'} found.`,
      count,
    };
  } catch {
    return { err: `${checking ? 'Saved. ' : ''}Connection lost. Check your connection to Conclave and try again.` };
  }
}
