# Edit target recheck

Use when a file was edited more than once, or when an edit fails to match.

## Steps
1. Before every edit_file on an already-touched file, call read_file on that file with the range you are about to change.
2. Copy the edit string verbatim from the read_file output. Do not reconstruct it from memory.
3. If the edit string is not found, stop; re-read the range, pick the closest unique anchor, retry once.
4. Edit the smallest unique block (3-8 lines). Never pass a whole function body as the edit string.
5. After the edit, continue with the next change; do not re-read the whole file unless the target moved.

## Example
- read_file path=packages/web/src/tunnel.ts offset=40 limit=25
- edit_file path=packages/web/src/tunnel.ts old=<exact lines from output>

## Notes
- One read per edit, not per file.
- Keep going until the task's change set is done.