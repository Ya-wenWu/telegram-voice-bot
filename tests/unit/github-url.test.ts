import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseGitHubUrl } from '../../src/services/github';

describe('GitHub Explorer: URLs people actually paste', () => {
  const same = (input: string, owner: string, repo: string) => {
    const p = parseGitHubUrl(input);
    assert.equal(p.owner, owner);
    assert.equal(p.repo, repo);
    assert.equal(p.canonicalUrl, `https://github.com/${owner}/${repo}`);
    return p;
  };

  it('accepts the plain address-bar form, with stray spaces and a trailing slash', () => {
    same('https://github.com/vitejs/vite', 'vitejs', 'vite');
    same('  https://github.com/vitejs/vite/  ', 'vitejs', 'vite');
    same('github.com/vitejs/vite', 'vitejs', 'vite');
    same('www.github.com/vitejs/vite', 'vitejs', 'vite');
  });

  it('accepts clone-style and shorthand forms', () => {
    same('https://github.com/Ya-wenWu/telegram-voice-bot.git', 'Ya-wenWu', 'telegram-voice-bot');
    same('git@github.com:Ya-wenWu/telegram-voice-bot.git', 'Ya-wenWu', 'telegram-voice-bot');
    same('Ya-wenWu/telegram-voice-bot', 'Ya-wenWu', 'telegram-voice-bot');
  });

  it('reads the branch and folder from a tree link', () => {
    const p = parseGitHubUrl('https://github.com/Ya-wenWu/telegram-voice-bot/tree/main/telegram-voice-bot/bot');
    assert.equal(p.branch, 'main');
    assert.equal(p.subPath, 'telegram-voice-bot/bot');
    assert.equal(p.isBlob, false);
  });

  it('marks a file (blob) link as a file', () => {
    const p = parseGitHubUrl('https://github.com/vitejs/vite/blob/main/packages/vite/package.json');
    assert.equal(p.isBlob, true);
    assert.equal(p.subPath, 'packages/vite/package.json');
  });

  it('ignores query strings and anchors copied from the browser', () => {
    same('https://github.com/vitejs/vite?tab=readme-ov-file#readme', 'vitejs', 'vite');
  });

  it('explains what is wrong in plain terms for bad input', () => {
    assert.throws(() => parseGitHubUrl(''), /Paste a GitHub repository URL/);
    assert.throws(() => parseGitHubUrl('https://gitlab.com/foo/bar'), /Only github\.com/);
    assert.throws(() => parseGitHubUrl('https://github.com/vitejs'), /Incomplete GitHub URL/);
    assert.throws(() => parseGitHubUrl('這不是網址'), Error);
  });

  it('does not treat a look-alike host as GitHub', () => {
    assert.throws(() => parseGitHubUrl('https://github.com.evil.example/vitejs/vite'), /Only github\.com/);
    assert.throws(() => parseGitHubUrl('https://evilgithub.com/vitejs/vite'), /Only github\.com/);
  });

  it('fails with an Error, not a crash, on a malformed percent escape', () => {
    assert.throws(() => parseGitHubUrl('https://github.com/foo%zz/bar'), Error);
  });
});
