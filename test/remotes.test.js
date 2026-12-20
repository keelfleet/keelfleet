const test = require('node:test');
const assert = require('node:assert');
const R = require('../lib/remotes');

test('credentials never leave a remote URL or git\'s error text', () => {
  assert.equal(R.redact('https://user:ghp_secret@github.com/o/r.git'), 'https://github.com/o/r.git');
  assert.equal(R.redact('fatal: unable to access \'https://x-access-token:abc@github.com/o/r.git/\': 403'), 'fatal: unable to access \'https://github.com/o/r.git/\': 403');
  assert.equal(R.redact('git@github.com:o/r.git'), 'git@github.com:o/r.git', 'scp-style user is not a secret and stays');
});

test('parseRemotes reads git remote -v, once per remote, fetch URL first', () => {
  const out = 'origin\thttps://tok@github.com/o/r.git (fetch)\norigin\thttps://tok@github.com/o/r.git (push)\nbackup\t/srv/git/r.git (fetch)\nbackup\t/srv/git/r.git (push)\n';
  assert.deepEqual(R.parseRemotes(out), [{ name: 'origin', url: 'https://github.com/o/r.git' }, { name: 'backup', url: '/srv/git/r.git' }]);
  assert.deepEqual(R.parseRemotes(''), []);
});

test('webRepo understands https, ssh and scp-style URLs, and refuses local paths', () => {
  assert.deepEqual(R.webRepo('https://github.com/o/r.git'), { host: 'github.com', repo: 'o/r' });
  assert.deepEqual(R.webRepo('git@github.com:o/r.git'), { host: 'github.com', repo: 'o/r' });
  assert.deepEqual(R.webRepo('ssh://git@ssh.github.com:443/o/r.git'), { host: 'github.com', repo: 'o/r' });
  assert.deepEqual(R.webRepo('https://gitlab.example.com:8443/group/sub/r.git'), { host: 'gitlab.example.com:8443', repo: 'group/sub/r' });
  assert.deepEqual(R.webRepo('ssh://git@gitlab.example.com:2222/group/r.git'), { host: 'gitlab.example.com', repo: 'group/r' }, 'an ssh port is not the web port');
  assert.equal(R.webRepo('/srv/git/r.git'), null);
  assert.equal(R.webRepo('../r.git'), null);
  assert.equal(R.webRepo('file:///srv/git/r.git'), null);
  assert.equal(R.webRepo('C:\\repos\\r'), null);
});

test('compareUrl opens a pull request on GitHub, GitLab and Bitbucket; others get none', () => {
  assert.equal(R.compareUrl('git@github.com:o/r.git', 'main', 'keelfleet/builder'), 'https://github.com/o/r/compare/main...keelfleet/builder?expand=1');
  assert.equal(R.compareUrl('https://tok@github.com/o/r', 'release/1.0', 'keelfleet/a b'), 'https://github.com/o/r/compare/release/1.0...keelfleet/a%20b?expand=1');
  assert.equal(R.compareUrl('https://gitlab.com/g/r.git', 'main', 'keelfleet/x'), 'https://gitlab.com/g/r/-/merge_requests/new?merge_request%5Bsource_branch%5D=keelfleet%2Fx&merge_request%5Btarget_branch%5D=main');
  assert.equal(R.compareUrl('git@bitbucket.org:t/r.git', 'main', 'keelfleet/x'), 'https://bitbucket.org/t/r/pull-requests/new?source=keelfleet%2Fx&dest=main');
  assert.equal(R.compareUrl('https://git.example.com/o/r.git', 'main', 'x'), null);
  assert.equal(R.compareUrl('/srv/git/r.git', 'main', 'x'), null);
});
