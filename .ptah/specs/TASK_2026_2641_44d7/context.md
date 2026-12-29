# Fix the entitlements path of the signed macOS build

## Background

The second publish run of v2.1.5 (52177734784) failed in "Package for platform" on macOS:
`assets/entitlements.mac.plist: cannot read entitlement data`. Nothing was published.

electron-builder 26 gives an explicit `mac.entitlements` value to `codesign` without
resolving it, so it is relative to the working directory. Packaging runs in the repository
root, where `assets/` does not exist. The lines came in with 286d5a467b, after the last
signed release build that passed. Dry runs did not find the fault because they built macOS
without a signature.

## Change

- `electron-builder.yml`: both paths are relative to the repository root.
- `publish-electron.yml`: a macOS build without the certificate gets an ad-hoc signature with
  the same options and entitlements. All macOS builds check the signature and the audio-input
  entitlement. Gatekeeper and notarization checks still run only with the certificate.
- `mac-microphone.spec.ts`: reads the file at the configured path from the repository root.

## Verification

- Focused spec tests, then a publish dry run of the branch for all three platforms.
- Not covered before the release: the Developer ID certificate and notarization. They work only
  on `release/electron`.
