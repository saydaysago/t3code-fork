# saydaysago/t3code-fork

This repository is a standalone copy (not a GitHub fork) of upstream [pingdotgg/t3code](https://github.com/pingdotgg/t3code) at a stable release tag plus a small stack of commits on branch `fork`. Each upstream stable release gets the same commits applied again, then a fork release.

## What the fork adds

| Change                                                                                                                                                                                                                                              | Surfaces                       | Main files                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Send now** on a Claude steer that shows "waiting to be read". It takes the queued prompt back (`cancel_async_message`) and offers it again at priority `now` with a human origin, as Claude Code's Ctrl+Enter does. Normal steering is unchanged. | server, web, desktop, mobile   | `ClaudeAdapterV2.ts` (`sendSteerNow`), `Orchestrator.ts` (`dispatchSteerSendNow`), command `steer.send-now`, effect `provider-turn.steer-now`, `TimelineUserMessageRow.tsx`, `SteerSendNowButton.tsx` |
| HTTP quota accounts may list `modelPatterns`. A thread whose model id contains a pattern shows that account's windows.                                                                                                                              | contracts, shared, web, mobile | `providerUsageLimits.ts`, `usageLimits.ts` (`threadHttpQuotas`)                                                                                                                                       |
| Mobile thread header **usage menu** beside git and terminal: context use, then the provider's limit windows and matched HTTP quotas.                                                                                                                | mobile                         | `useThreadUsageMenu.ts`, `ThreadHeader.tsx`                                                                                                                                                           |
| Release plumbing: server updates download from this fork; Android builds take their package, name and version code from the environment; `fork-release.yml` builds and publishes.                                                                   | build                          | `packages/shared/src/cliRelease.ts`, `apps/mobile/app.config.ts`, `.github/workflows/fork-release.yml`                                                                                                |

## Versions

Upstream `X.Y.Z` plus fork build `N` is `X.Y.(Z*100+N)`. Example: upstream 0.1.13, fork build 1 is `0.1.1301`. Fork versions sort above the upstream release they are based on.

## Update procedure

1. Start from the new upstream stable tag `vX.Y.Z`.
2. Cherry-pick the fork commits (`git log --reverse <old-tag>..fork`).
3. Resolve conflicts in `apps/{web,mobile}/src/i18n/translations/*.json` by taking the upstream side, then run `vp run i18n:generate` in `apps/web` and `apps/mobile` and `vp fmt` on those folders. Resolve other conflicts so both intents survive.
4. Gate: `vp run check:changed vX.Y.Z` passes.
5. Move `fork` to the result, push, and run the **Fork release** workflow with the new version.

The Android APK needs the repository secrets `FORK_ANDROID_KEYSTORE_B64` and `FORK_ANDROID_KEYSTORE_PASSWORD` (key alias `fork-release`). The same key must sign every build, or the phone refuses the update.
