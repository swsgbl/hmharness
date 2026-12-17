@echo off
setlocal enabledelayedexpansion
rem The seventh real reading of the gate of a part (2026-12-18): handoffSectionChars 8000 -> 1000 with handoffRoll on and handoffRollAfter 1 - the roll comes once one section stands since the base - against the default, on one-evidence-source, two pairs, under the small window. The rules and expectations were written before launch (G:/hmh-eval/part-gate/reading7-before.md). Code: the main at 95f661c, built in the second worktree.
cd /d G:\hmharness-wtR
set "PATH={{NODE_DIR}};%PATH%"
node --import tsx .audit/selfevo/part-gate-real-3.mts G:/hmh-eval/providers.json amd DeepSeek-V4.1-Flash G:/hmh-eval/part-gate/tasks-one G:/hmh-eval/part-gate/roll2 4000000 2 32000 handoffSectionChars=1000,handoffRoll=true,handoffRollAfter=1 >> "{{OUT}}\part-gate-roll2.log" 2>&1
echo exit=!ERRORLEVEL! >> "{{OUT}}\part-gate-roll2.log"
echo === done %DATE% %TIME% >> "{{OUT}}\part-gate-roll2.log"
echo done > "{{OUT}}\part-gate-roll2.done"
exit /b 0
