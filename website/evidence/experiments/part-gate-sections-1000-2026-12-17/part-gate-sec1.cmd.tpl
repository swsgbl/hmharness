@echo off
setlocal enabledelayedexpansion
rem The fifth real reading of the gate of a part (2026-12-17): handoffSectionChars 8000 -> 1000 against the default - a section that fits beside a standing handoff - on one-evidence-source, two pairs, under the small window. The rules and expectations were written before launch (G:/hmh-eval/part-gate/reading5-before.md). Code: the main at ea8b7fb, built in the second worktree.
cd /d G:\hmharness-wtR
set "PATH={{NODE_DIR}};%PATH%"
node --import tsx .audit/selfevo/part-gate-real-2.mts G:/hmh-eval/providers.json amd DeepSeek-V4.1-Flash G:/hmh-eval/part-gate/tasks-one G:/hmh-eval/part-gate/sec1 4000000 2 32000 handoffSectionChars 8000 1000 >> "{{OUT}}\part-gate-sec1.log" 2>&1
echo exit=!ERRORLEVEL! >> "{{OUT}}\part-gate-sec1.log"
echo === done %DATE% %TIME% >> "{{OUT}}\part-gate-sec1.log"
echo done > "{{OUT}}\part-gate-sec1.done"
exit /b 0
