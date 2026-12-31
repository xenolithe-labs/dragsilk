// The environment every git call of the tracker runs with. No GIT_* variable of the server's own environment steers git
// somewhere else; the system and the user's global configuration are not read; git never asks, never waits for a lock,
// never opens a pager. Pure: no git is run here.

/** The environment for git: whatever GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE ... the server was started with must not steer it somewhere else. */
export function gitEnv(from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(from).filter(([k]) => !k.startsWith('GIT_')));
}

/** `gitEnv()` plus the settings of the code sync (contract section 3.1 of the build spec). */
export function syncGitEnv(from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...gitEnv(from),
    GIT_CONFIG_NOSYSTEM: '1',
    // the owner's own global settings (aliases, a pager, log.showSignature, an external diff) must not change what is parsed
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    // refs/replace/* must not change what an object name reads as (a replaced blob would serve another file's text)
    GIT_NO_REPLACE_OBJECTS: '1',
    // `.git/info/grafts` (an old way to rewrite parents) survives --no-replace-objects: it would change what `log`, `rev-list` and `merge-base`
    // walk. The empty file means "no grafts". A SHALLOW repository (`.git/shallow`) is not changed by this: its history is cut at the
    // shallow commits, so a walk is shorter and `merge-base --is-ancestor` fails (git does not know the commit beyond the cut); reading a tree or a file at a
    // full commit id is unaffected, and a shallow file cannot show another file's text, so the gate needs no defence against it.
    GIT_GRAFT_FILE: '/dev/null',
    // A PARTIAL clone (`git clone --filter=blob:none`) fetches a missing object from its remote the moment it is read: a page view or an
    // import would open the owner's git remote (credentials, a wait, a hang). A read of the tracker never opens a remote: git fails
    // instead and the read gate answers "error" (F3 of the second review of the read gate). `GIT_NO_LAZY_FETCH` is the switch (git 2.45
    // and later; checked on git 2.50.1: `cat-file` then says "Not a valid object name" and `ls-tree -l` prints the size as BAD). An
    // empty `GIT_ALLOW_PROTOCOL` forbids every transport, so a git too old to know the first switch fails at "transport not allowed"
    // (checked: "transport 'file' not allowed", nothing fetched). The tracker runs no fetch, pull, push or clone through this environment.
    GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: '',
    LC_ALL: 'C',
  };
}
