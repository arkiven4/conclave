import { describe, expect, it } from 'vitest';
import { parsePreview, previewAllowed } from '../src/web/link-preview.js';

describe('link preview', () => {
  it('reads Open Graph first, then <title> and meta description', () => {
    const og = `<head><meta property="og:title" content="Big &amp; Bold"><meta content='About it' property='og:description'><meta property="og:site_name" content="Ex"></head>`;
    expect(parsePreview(og, 'https://ex.com/a')).toEqual({
      url: 'https://ex.com/a',
      title: 'Big & Bold',
      description: 'About it',
      site: 'Ex',
    });
    expect(
      parsePreview('<title> Plain\n page </title><meta name="description" content="d">', 'https://ex.com/')
    ).toEqual({
      url: 'https://ex.com/',
      title: 'Plain page',
      description: 'd',
      site: 'ex.com',
    });
    expect(parsePreview('<p>no title</p>', 'https://ex.com/')).toBeNull();
  });

  it('refuses non-http, credentials and loopback names', () => {
    expect(previewAllowed('https://example.com/x')?.href).toBe('https://example.com/x');
    for (const u of [
      'file:///etc/passwd',
      'https://u:p@ex.com/',
      'http://localhost:3000/',
      'http://127.0.0.1/',
      'http://a.localhost/',
      'http://[::1]/',
      'nope',
    ])
      expect(previewAllowed(u)).toBeNull();
  });
});
