# R3 Code release readiness

## macOS beta

R3 publishes beta builds for Apple silicon on [GitHub Releases](https://github.com/jasonkneen/r3code/releases).
Use the disk image and checksum from the same release. A local development
bundle is not a distribution build. The beta bundles R3's Rust server, not
the official T3 server. It uses `~/.r3/server` for local server data. Back up
that directory with the app stopped before upgrading: the first launch can
migrate its database. Providers and local speech may require external tools;
the speech worker needs Node.js 22 or later. The privacy policy is a draft and
the [licensing review](../LICENSING.md) is ongoing.

## Historical audit: 0.1.9

The notes below document the November 2026 local development candidate, not
the current beta. That candidate was not approved for distribution.

## Confirmed gaps at the time of the 0.1.9 audit

- The bundle builder can include the published T3 0.1.9 runtime, a native local-server supervisor and a pinned standalone Python runtime for the theme helper. Isolated supervisor and fake-host launcher tests cover private bootstrap creation, R3 client authentication, project and thread creation, locking and shutdown. The supervisor also accepts an existing owner-controlled, readable T3 directory without changing its permissions, while rejecting directories writable by others. Clean-machine startup, real providers, and runtime operation on migrated production-data copies have not been verified.
- The bundle builder now uses `com.jasonkneen.r3code` as its macOS identifier. The existing NSH internal app id remains `com.example.t3ui` to preserve its storage path. The new bundle identifier can cause macOS to request permissions again; the resulting installed-app behavior has not been verified.
- The current native supervisor defaults to the existing `~/.t3` data directory when no connection settings are present. Starting the app can therefore open or migrate T3's data. Both T3 and R3 databases were backed up before installation, but runtime behavior against those real databases has not been tested.
- The installed local build is ad-hoc signed. A separate candidate and DMG were signed with Developer ID and the hardened runtime. Notarization, stapling and a clean-machine Gatekeeper check remain outstanding: the existing `infinitty` notarytool profile reached Apple, but Apple returned HTTP 403 because a developer agreement is missing or expired. The account holder must resolve it.
- The privacy policy is a draft. The source and dependency license provenance audit and complete third-party notices remain unfinished; the repository still declares Apache-2.0 for the original Rust workspace while R3's stated license is AGPL-3.0-only. A generated Apple silicon native dependency inventory now contains 620 crates and their detected license texts. Cargo-about logged two deprecated GPL-2.0 identifier parsing errors that need review, and separate NOTICE requirements have not been fully checked.
- A source-review archive was staged against a candidate whose non-ignored input fingerprints match the recorded build inputs. A redacted gitleaks scan of the R3 and native-host portions returned 29 possible matches, including test webhook tokens and public configuration; review them before sharing. The upstream source archives inside it were not scanned in that pass. Later source changes require a fresh candidate and archive.
- The worktree contains substantial uncommitted changes. Build identity marks this as dirty; a release must identify and review the exact source and upstream server inputs.
- This repository currently has no configured Git remote. The NSH host is a separate, locally modified checkout (`277cb9e8c23d6692755152b503099b9770693ba8` at this audit), including an untracked native vendor directory. Its source and notices must be captured alongside R3's exact release source before distribution. No repository has been pushed.
- User-reported interaction and visual parity items remain open; live startup and side-by-side acceptance have not been run, so no parity item is closed by this document.

## Candidate source and theme controls

- Use `tools/rebuild_r3_app.py --default-theme --capture-source --python-archive <pinned-python-archive> --output <candidate.app>` for a candidate. The default-theme option avoids packaging the builder's saved theme and custom themes. The source option fingerprints the non-ignored R3 and native-host inputs before and after building. Do not use `--skip-host-build` to claim that the packaged native host was compiled from the recorded host checkout.
- The source-staging step checks recorded input fingerprints again before and after staging. These fingerprints detect changes to the enumerated checkout inputs; they do not capture ignored build dependencies, prove bit-for-bit reproducibility, settle licensing, or replace a sensitive-content review. Inspect the archive before sharing.

## Evidence

- The current Applications copy contains the official v0.1.9 server and a pinned standalone Python 3.11.18 theme runtime. Its app signature was verified, the saved local theme was retained, and the supervisor, fake-host launcher and theme helper passed isolated tests. `/Applications/.R3 Code-previous-20261115T010224512232Z.app` retains the prior app, and a private backup of the R3 and T3 databases is in `~/.t3codegpui/release-backups/20261115T010020004656Z`. The installed app was not launched by this workflow.
- The current Developer ID signed DMG and matching source-review snapshot are in `build/release-candidates/0.1.9-20261115-self-contained/`. The mounted DMG signature, Applications shortcut, server hash, Python runtime and notices were verified. The signed Python helper answered an isolated theme request. The DMG is not notarized or stapled, and the source snapshot still needs sensitive-content and license review.

- The staged `/tmp/R3Code-staged-20261114.app` is ad-hoc signed and predates later source changes. It is not the release candidate.
- The official T3 `t3-0.1.9-darwin-arm64.tar.gz` matched the release checksum and its executable passed the disposable R3-client authentication, project and thread probe. This does not test native socket behavior or providers.
- The native standalone supervisor also passed against the official runtime with disposable data, including parent exit and direct termination. The full published archive and executable hashes are checked against the selected release before the server is bundled and its version and commit are stamped into the app. A complete dependency license audit remains open.
- An ad-hoc signed integration DMG mounted with an Applications shortcut and the complete server inside the app. Its server executable hash matched the selected official release. The bundled supervisor passed its disposable R3-client and lifecycle test, including rejecting insecure state and symlink locks. A fake-host launcher fixture verified bootstrap and shutdown without launching R3. This DMG is not the final signed release.
- A newer ad-hoc candidate, `/tmp/R3Code-candidate-20261115-2.app`, includes the rebuilt native host, official server, native supervisor and the new macOS bundle identifier; `codesign --verify --deep --strict` passed. It still has the dirty source marker and is not Developer ID signed or notarized.
- A separate Developer ID signed copy was created at `/tmp/R3Code-developer-id.app`, preserving the official T3 server's signature. Its isolated supervisor test and fake-host launcher retry passed; an earlier launcher shutdown test timed out while other heavy jobs were running, so lifecycle reliability still needs investigation and real-app acceptance. This signed copy predates later packaging-script changes.
- A locally signed DMG was built at `/tmp/R3Code-0.1.9-unsigned-notary.dmg`; its app signature, bundled server hash and Applications shortcut were verified. It is not notarized. The existing `infinitty` notarytool profile reached Apple but returned HTTP 403 stating that a required agreement is missing or expired. The account holder must resolve that agreement before notarization can proceed.
- `/Applications/R3Code.app` was replaced with the newer ad-hoc local build, including the verified server and a macOS 13.5 deployment target. The previous app is retained at `/Applications/.R3Code-previous-20261115T001233906940Z.app`; a private SQLite backup is under `~/.t3codegpui/release-backups/20261115T001055989480Z`. The installed app was not launched.
- The full PR suite most recently passed 59 of 60 tests; its failed title-cancel test passed in isolation. The full suite has not been rerun after the isolated retry.

## Linux self-contained build

The Linux build path is a sibling to the macOS `.app` build, producing a portable `R3Code-x86_64.AppImage` via `python3 tools/rebuild_r3_appimage.py`. The launcher self-resolves its bundle through `readlink("/proc/self/exe")`, so the AppImage works when mounted at any runtime path.

**Verified**

- The native host compiles on Linux (mac-only features compile out via `#[cfg(target_os = "macos")]`).
- The server compiles on Linux.
- The runtime-dependency probes resolve the required WebKitGTK 4.1, GTK 3, Vulkan and FUSE sonames/packages. Systems that cannot install FUSE can still run the AppImage via `--appimage-extract-and-run`.
- The launcher, supervisor, staging and AppImage packaging tests pass.
- The boot smoke test is a gated opt-in (`T3GPUI_RUN_LINUX_BOOT=1`), not run by default.

**Not yet verified**

- A real-provider end-to-end session on Linux.
- Side-by-side visual parity with the macOS build.
- A notarised or distributed AppImage — the staged AppImage is ad-hoc and is not a signed distribution.
