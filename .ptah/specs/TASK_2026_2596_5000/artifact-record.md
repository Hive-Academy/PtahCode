# Artifact record: gh 2.108.0 (coordinator, 2026-12-23)

Source: https://github.com/cli/cli/releases/download/v2.108.0/<asset>. Size and SHA-256 were compared with the table in implementation-plan.md section 4.1.
`gh release verify-asset v2.108.0 <asset> -R cli/cli` ran with the verified Linux gh 2.108.0; exit code 0 for each asset (tag commit 2f28d66f...).

| Asset | Size | SHA-256 | Attestation | Members | Executable member |
| ----- | ---- | ------- | ----------- | ------- | ----------------- |
| gh_2.108.0_windows_amd64.zip | equal | equal | valid | 2 | bin/gh.exe |
| gh_2.108.0_windows_arm64.zip | equal | equal | valid | 2 | bin/gh.exe |
| gh_2.108.0_macOS_amd64.zip | equal | equal | valid | 245 | gh_2.108.0_macOS_amd64/bin/gh |
| gh_2.108.0_macOS_arm64.zip | equal | equal | valid | 245 | gh_2.108.0_macOS_arm64/bin/gh |
| gh_2.108.0_linux_amd64.tar.gz | equal | equal | valid | 245 | gh_2.108.0_linux_amd64/bin/gh |
| gh_2.108.0_linux_arm64.tar.gz | equal | equal | valid | 245 | gh_2.108.0_linux_arm64/bin/gh |

Not proved here: the system tar on Windows and macOS, codesign, quarantine and Windows policy behavior (CI or unproven-items.md).
