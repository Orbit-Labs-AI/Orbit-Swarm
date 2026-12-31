# repository: work can't be joined
Looks like: conflict, refused push, a lock, commits that are gone, two who undo each other.
First: `swarm repo show`; `git status` in the worktree concerned.
Then: conflict → the author takes the trunk in and solves it, he knows what he meant. Refused → fetch, look, once more. A lock → whose is it, does that program live? The trunk moved → our commits lie under refs/swarm/kept/: join them, don't push over. Objects broken → fetch them from another copy.
Never: `push --force`, `reset --hard` on what isn't yours, remove a worktree with uncommitted files.
Over when: the landing is on the trunk, here and on the other side.
Hand on to: the coordinator; the person if he rewrote history himself.
