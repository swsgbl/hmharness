@echo off
setlocal enabledelayedexpansion
rem The sixth real reading of the gate of a part (2026-12-17): handoffSectionChars 8000 -> 1000 with handoffRoll on - the rolling handoff - against the default, on one-evidence-source, two pairs, under the small window. The rules and expectations were written before launch (G:/hmh-eval/part-gate/reading6-before.md). Code: the main at 0cb4712, built in the second worktree.
cd /d G:\hmharness-wtR
set "PATH={{NODE_DIR}};%PATH%"
node --import tsx .audit/selfevo/part-gate-real-3.mts G:/hmh-eval/providers.json amd DeepSeek-V4.1-Flash G:/hmh-eval/part-gate/tasks-one G:/hmh-eval/part-gate/roll1 4000000 2 32000 handoffSectionChars=1000,handoffRoll=true >> "{{OUT}}\part-gate-roll1.log" 2>&1
echo exit=!ERRORLEVEL! >> "{{OUT}}\part-gate-roll1.log"
echo === done %DATE% %TIME% >> "{{OUT}}\part-gate-roll1.log"
echo done > "{{OUT}}\part-gate-roll1.done"
exit /b 0
