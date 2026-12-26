# Tunnel key setup fails on Ubuntu 26.04 (sudo-rs)

## Problem
Machines > Add machine > Tunnel key failed with "The packaged tunnel helper could not complete the operation", then
"Tunnel cleanup pending". Retry cleanup failed the same way, so pairing stayed blocked.

## Cause
`runHelper` matched only the classic `sudo -n` message, `sudo: a password is required`. Ubuntu 26.04 ships sudo-rs as its
default sudo. sudo-rs 0.2.13 exits 1 with `sudo: interactive authentication is required`. Ptah reported `helper-failed`,
so it never showed the terminal command. The helper had not run and the machine was unchanged.

## Change
`runHelper` accepts both exact messages. Install and removal then show the existing one-time terminal command. A machine
that is already stuck in pending cleanup can recover with Retry cleanup.

## Not covered
sudo-rs also words its "user is not allowed" messages differently. Those still report `helper-failed`. They were not
reproduced on a real machine, so this change does not guess at them.
