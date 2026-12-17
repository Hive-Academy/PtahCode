# Task: Make Sentry error reporting opt-in (issue #1695)

**Status:** in_review
**Type:** FEATURE
**Branch:** feat/sentry-opt-in
**Issue:** https://github.com/Hive-Academy/PtahCode/issues/1695

## Request

Production builds of the desktop app send error reports to Sentry with no
setting to turn this off. Make error reporting opt-in: Sentry must not
initialize and must send nothing unless the user turns it on. Add a Settings
toggle, document what is sent and how to turn it off in the README, and cover
the behaviour with focused specs.
