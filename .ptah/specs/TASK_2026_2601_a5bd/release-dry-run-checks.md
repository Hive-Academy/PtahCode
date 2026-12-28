# Packaged checks for the release dry run

Runtime: Node 26.15.1 in `resources/sandbox-runtime/`. "Auto" = a step in
`.github/workflows/publish-electron.yml`. "Person" = a human must do it.

| # | Platform | Step | Expected result | Who |
|---|----------|------|-----------------|-----|
| 1 | all | `fetch-sandbox-runtime.js --target <t>` before packing | SHA-256 matches; build stops on mismatch | Auto |
| 2 | win-x64 | `verify-packed-sandbox-runtime.js` on win-unpacked | `node.exe` starts, reports v26.15.1; TCP, UDP, DNS, unix socket, listen and fetch denied; file read, child process and native addon denied | Auto |
| 3 | darwin-arm64 | same script on the packed `.app` | same as row 2 | Auto |
| 4 | linux-x64 | same script on linux-unpacked | same as row 2 | Auto |
| 5 | win-x64 | Run row 2 from a path with spaces and non-ASCII letters | same as row 2 | Person (check the script output) |
| 6 | win-x64 | Install the Store (MSIX/appx) package and run one `execute_code` call | The log shows the bundled runtime; no warning about a missing runtime; a network call from the code fails | Person |
| 7 | darwin-arm64 | `codesign -dvv` and `codesign --verify --strict` on `Contents/Resources/sandbox-runtime/node` of the signed, notarized app | Binary is signed with the same Team ID; notarization accepts it | Auto (script, signed build only), confirm Person |
| 8 | darwin-arm64 | Download the DMG, move the app to /Applications, run one `execute_code` call | Gatekeeper accepts the binary; no quarantine prompt; network call fails | Person |
| 9 | linux-x64 | AppImage: run twice from two different folders, one `execute_code` call each | Bundled runtime found at the new mount path each time; network call fails | Person |
| 10 | linux-x64 | `.deb`: install, check `ls -l /opt/*/resources/sandbox-runtime/node` | exec bit set; one `execute_code` call works | Person |
| 11 | each | In the app, run `execute_code` with `fetch`, `net.connect`, `dns.lookup` | Each fails; the host log shows no "no network denial" warning | Person |
| 12 | each | Installer size | Growth near 41 MB (win), 31 MB (mac), 35 MB (linux) compressed | Person |

Not verified in the local build (Linux only): rows 2, 3, 5 to 12 on their own platform. Only the
Linux binary was fetched and checked, on a path with spaces and non-ASCII letters.
