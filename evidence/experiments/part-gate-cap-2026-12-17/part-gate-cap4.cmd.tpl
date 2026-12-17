@echo off
setlocal enabledelayedexpansion
rem The fourth real reading of the gate of a part (2026-12-17): the cap of the handoff against the default, on one-evidence-source, two pairs, under the small window - the third reading's second lever read again, now that the merge prompt states the cap. The rules and expectations were written before launch (G:/hmh-eval/part-gate/reading4-before.md). Code: the main after the cap was stated, built in the second worktree.
cd /d G:\hmharness-wtR
set "PATH={{NODE_DIR}};%PATH%"
node --import tsx .audit/selfevo/part-gate-real-2.mts G:/hmh-eval/providers.json amd DeepSeek-V4.1-Flash G:/hmh-eval/part-gate/tasks-one G:/hmh-eval/part-gate/cap4 4000000 2 32000 maxHandoffChars 8000 4000 >> "{{OUT}}\part-gate-cap4.log" 2>&1
echo exit=!ERRORLEVEL! >> "{{OUT}}\part-gate-cap4.log"
echo === done %DATE% %TIME% >> "{{OUT}}\part-gate-cap4.log"
echo done > "{{OUT}}\part-gate-cap4.done"
exit /b 0
