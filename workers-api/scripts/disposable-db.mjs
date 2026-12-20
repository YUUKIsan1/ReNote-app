// Destructive schema/security fixtures are restricted to dedicated loopback DBs.
// Never accept a project URL, production secret, remote host or arbitrary DB name.
export function requireDisposableDb(url) {
  let target;
  try { target = new URL(url); } catch { throw new Error('A disposable loopback database URL is required'); }
  if (!['postgres:', 'postgresql:'].includes(target.protocol)
      || !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)
      || !/^\/renote_(?:security|upgrade|schema)(?:_[a-z0-9_]+)?$/.test(target.pathname)
      || target.search || target.hash) {
    throw new Error('Only dedicated renote_security/upgrade/schema loopback databases are allowed');
  }
  return url;
}
