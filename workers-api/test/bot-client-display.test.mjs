import assert from 'node:assert/strict';
import test from 'node:test';
import { botClientName, botRedirectHost } from '../src/bot-client-display.ts';
test('Bot labels remove controls/bidi, bound Unicode names and keep HTML as text', () => {
  assert.equal(botClientName(' \u0000Muse\n\t\u202e Bot '), 'Muse Bot');
  assert.equal(botClientName('Mu\u2028se\u2029 Bot'), 'Muse Bot');
  assert.equal(botClientName('😀'.repeat(80)), '😀'.repeat(64));
  assert.equal(botClientName('<script>value</script>'), '<script>value</script>');
  for (const value of [undefined, null, '', ' \n\t\u200b', '\u2028\u2029', {}]) assert.equal(botClientName(value), null);
});
test('Bot host labels accept canonical hostnames only, never paths, queries or credentials', () => {
  for (const host of ['client.example', '127.0.0.1', '[::1]', 'xn--wgv71a119e.jp']) assert.equal(botRedirectHost(host), host);
  for (const value of [null, '', 'a'.repeat(254), 'https://client.example', 'client.example/path', 'client.example?code=private', 'user:secret@client.example', 'client.example#state', '<script>', 'client.example:443']) assert.equal(botRedirectHost(value), null);
});
