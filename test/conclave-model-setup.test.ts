import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error The Conclave frontend ships ES modules directly.
import { saveModelEndpoint } from '../src/web/public/conclave/model-setup.js';

const host = { id: 'example', apiKey: 'example-key' };

afterEach(() => vi.unstubAllGlobals());

describe('model setup feedback', () => {
  it('checks the saved key and reports the model count', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ success: false, errorCode: 'ALREADY_EXISTS' }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(Response.json({ success: true, data: { models: ['one', 'two'] } }));
    vi.stubGlobal('fetch', fetch);
    const check = vi.fn(() => expect(fetch).toHaveBeenCalledTimes(2));

    await expect(saveModelEndpoint(host, check)).resolves.toEqual({ ok: 'Key works, 2 models found.', count: 2 });
    expect(check).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenNthCalledWith(2, 'api/model-endpoints/example', expect.objectContaining({ method: 'PUT' }));
  });

  it('shows discovery errors even when the server returns HTTP 200', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ success: true }))
        .mockResolvedValueOnce(Response.json({ success: false, error: 'Could not reach endpoint: HTTP 401' }))
    );

    await expect(saveModelEndpoint(host, () => {})).resolves.toEqual({
      err: 'Saved. Could not reach endpoint: HTTP 401 Check the API key and try again.',
    });
  });

  it('explains the result when discovery returns zero eligible models', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ success: true }))
        .mockResolvedValueOnce(Response.json({ success: true, data: { models: [] } }))
    );

    await expect(saveModelEndpoint(host, () => {})).resolves.toEqual({
      ok: 'Saved. No eligible models found. Check which models the provider makes available.',
      count: 0,
    });
  });
});
