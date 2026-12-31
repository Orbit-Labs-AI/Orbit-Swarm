# Search logs
zh: 搜索日志
> Find one stored line and restore a deleted one.
## Points
1. Find a line
2. Restore a deletion
2.1. Keep the original date (later: after the format is stable)
## core: Kernel
### format: Agree on a line format
type: design
makes: line
why: agree before writing readers
done when:
- The page shows a line of each kind
### search: Search a log
needs: line
why: supply the public call
until: round > 1 and score >= 90%
most: 4
else: accept
best: score
done when:
- Found lines appear in order
#### index: Build the index
tags: feature, optimization
areas: src/index/
why: avoid a full scan
budget: $8, 2M tokens, 6 h
covers: 1
once: yes
done when:
- The index fits in memory
### restore: Restore deleted lines
after: search/index (reuse the line address)
why: recover a mistake
covers: 2
before: ci and approved >= 1
pull: open
issue: 14
done when:
- Restoration keeps the original words
