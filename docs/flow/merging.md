# Merging

The auto-merge workflow decides every merge. No chat decides one, except as [Short run, then a group](#short-run-then-a-group) and [Direct merge by Claude](#direct-merge-by-claude) say. The map is [`../DESK.md`](../DESK.md).

`.github/workflows/auto-merge.yml` squashes a PR at its checked head when all of these hold:

- GitHub says the PR merges cleanly (`mergeable` is true);
- `checks` and `loosen` are completed and green on the head;
- the newest review comment is clean at that head, and its reviewer differs from its builder. A docs-only PR under 400 changed lines needs only the clean marker, but in the newest review;
- `needs-owner` is absent and the newest review does not ask for Jarrod's look, or `owner-ok` counts. `owner-ok` counts only when the clerk's `Owner answer` comment carries `<!-- owner-ok: <head SHA> -->` for the PR's head;
- the PR touches no governance file: `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.mcp.json`, `README.md`, the rule documents in `docs/` (`docs/flow/`, `docs/OWNER.md` and `docs/DECISIONS-archive.md` included), `.claude/`, `.github/` apart from `workflows/ci.yml`, the merge scripts themselves, and `scripts/loosen-prove.mjs`, `scripts/registered-prove.mjs` and `scripts/size-prove.mjs`. Those merge only on Jarrod's own yes: the `owner-merge` label, below. The one other route is the [direct merge](#direct-merge-by-claude), and only for the files listed there;
- in `.github/workflows/ci.yml` and `package.json` the PR only adds lines, and each one registers a proof. The shapes are in `scripts/auto-merge-eligible.mjs`. Any other line needs `owner-merge`. The [direct merge](#direct-merge-by-claude) covers such a line only when it is test setup.

**`owner-merge` is his yes to one rule-file PR.** He taps "merge it" on that PR's card on the Desk page. The clerk adds the label, and its `Owner answer` comment carries `<!-- owner-merge: <head SHA> -->`. Only a comment that starts `Owner answer (Desk page` counts, so a review that quotes the marker is not his yes. The label counts only while that SHA is the PR's head. It lifts only the governance rule above: the checks and the clean review by a different model still apply. Any push to the PR takes it off, with `owner-ok`, `merge-by-chat` and `signal:green`, so he is asked again about the new head. No agent adds it except the clerk carrying his tap, or the project dispatch thread under the standing delegation below, and `owner-ok` never stands in for it. He can still merge on GitHub himself. Under his 2026-11-28 standing delegation (`docs/DECISIONS.md`), the project dispatch thread acts as the clerk for this label. It adds `owner-merge` only after a clean review at the head by a model other than the builder's. Its comment starts `Owner answer (Desk page, standing delegation 2026-11-28)` and carries the marker. It lists each such PR in its daily list for Jarrod.

## Short run, then a group

A full CI run uses about 25 to 35 machines, and only about 40 can run at once. So a PR that would run every browser leg gets a short run: build, size, types, `loosen`, all server checks, and in one browser job the smoke proofs, the proofs the PR changes and the proofs that name a file it changes. `scripts/ci-quick.mjs` has the rules. Docs-only and proof-only PRs still get the run that ends in `checks`.

- **A short run ends in `checks-short`, and never merges.** The names the ruleset requires are missing from it, so GitHub refuses the merge. Every route on this page needs `checks` from a full run. `checks-short` never stands in for it.
- **A reviewer may start on a green `checks-short`.** The reviewer still runs the proofs for the area the PR touches, in CI's font.
- **The full run happens on a branch named `claude/group-<number>`.** The merge thread merges reviewed PRs into it, each at its reviewed head, and opens it as a PR.
- **The merge thread lands the group**, today the thread "Test finished PRs together", pinned to the group's head and with a merge commit, so each reviewed commit reaches main unchanged. It does so when all of these hold:
  - `checks` and `loosen` are green on the group's head;
  - every member is still at the head the group holds, with a clean review of that head by a model other than its builder's;
  - no member has `needs-owner` or a red `loosen`, or changes a file that needs `owner-merge` or a direct merge;
  - the group's own commits are merges that git made by itself. If someone resolved a conflict by hand, a different model reviews the group's head first. That review says `Clean.` with its footer, but never carries the `<!-- review-desk: clean ... -->` marker: with it, auto-merge would squash the group and skip these rules;
  - the two [repo switches](#the-repo-switches) allow it, as for a direct merge.

  The group's PR needs no other review: the members have theirs. So `desk-gate` stays red on it, and it is not a required check.
- **A PR that can't join a group lands on its own.** That is a PR with a red `loosen` that has the owner's yes or the [two OKs](#two-oks-instead-of-his-yes), one whose `needs-owner` a counting `owner-ok` answers, one that needs `owner-merge`, one for the [direct merge](#direct-merge-by-claude), and a stack that can't be grouped. Once its review is clean, the merge thread adds the label `full-run` and re-runs all jobs of its CI run. That run is full and ends in `checks`, and the PR then lands by the rules above, unchanged. The label only asks for more tests, so it never needs Jarrod. Nobody else adds it, and never to skip the short run: each one costs a whole full run.
- **Size is judged by member.** On a group branch the build job holds each member to the growth one PR may have, at its own merge commit, and the whole group to the ceilings (`scripts/ci-group-size.mjs`). That needs one merge that git made by itself for each member, and nothing else on the branch. Otherwise the group is judged as one PR. If main has moved, build the group again on the new main; don't merge main in.
- **A clean PR never waits for company.** A group forms as soon as one PR is clean and no group is running. It may hold only that PR.
- **A red group is split in halves, and each half runs again.** Don't argue about which PR did it. One re-run of a known flaky proof comes first. The half that is green lands, and the PR that is left goes back to its builder.

## Direct merge by Claude

Jarrod's 2026-12-25 card answer ([`../DECISIONS.md`](../DECISIONS.md)): Claude may do the final merge step itself for a PR that changes test setup, size limits or rule files, when the PR is reviewed and green. Only the merge thread in his Claude project does it, today the thread "Test finished PRs together". A group it lands is the other case ([above](#short-run-then-a-group)). Builders and reviewers never merge.

The three kinds:

- **Test setup:** lines in `.github/workflows/ci.yml` and `package.json` that set up, register or run tests. It includes the lines in `README.md` that describe that setup, such as the browser leg list, and nothing else in `README.md`. PR 2977, which moved slow browser tests to more jobs, is one example.
- **Size limits:** `scripts/size-prove.mjs`.
- **Rule files:** `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `docs/DESK.md`, `docs/FRAMEWORK.md`, `docs/LANES.md`, `docs/HELPERS.md`, `docs/REVIEWING.md`, `docs/OWNER.md`, `docs/DECISIONS.md`, `docs/DECISIONS-archive.md` and `docs/flow/`.

A PR that also changes anything else on the governance list above, such as `.mcp.json`, `.claude/`, another workflow or a merge script, still needs `owner-merge`. So does one that changes a line in `ci.yml` or `package.json` that is not test setup.

- Reviewed means the newest review is clean at the head, by a model other than the builder's.
- Green means `checks` and `loosen` both succeeded on that head. A red `loosen` still needs the markers [below](#a-red-loosen-the-owner-approved): Jarrod's, or the reviewer's and Fable's together.
- The merge is pinned to that head. It needs no `owner-merge` label and no `Owner answer` comment.
- While `AUTO_MERGE` is not `on`, there is no direct merge. While `AUTO_MERGE_CODE` is `off`, there is none for a code PR.
- Everything else stays. New gameplay or a big look change still needs Jarrod's own yes, and so does a PR held by `needs-owner`. A replaced test line needs his yes or the [two OKs](#two-oks-instead-of-his-yes).

## The repo switches

Two repo variables switch it off. `AUTO_MERGE` is `on` today; anything else stops all auto-merging, the dispatcher's hand-over merges included: no PR is green then, a PR that would have merged turns red for Jarrod, and `merge-by-chat` comes off. Setting `AUTO_MERGE_CODE` to `off` stops it for code PRs only, and leaves small docs PRs merging. To re-check one PR, run the auto-merge workflow by hand with its number. The workflow starts only for an event that can make a PR eligible. If a green, clean PR did not merge, the merge thread finds it on its regular sweep and runs the workflow for it by hand.

**The workflow can't merge a PR that changes `ci.yml`.** GitHub refuses that to a workflow's own token, and every PR that registers a proof changes `ci.yml`. Only for that refusal, the workflow reads the head again. If it has not moved, the workflow posts `<!-- merge-by-chat: <head SHA> -->` and labels the PR `merge-by-chat`, and the dispatcher merges it at its next tick. A merge made with the workflow token starts no CI run on `main`, so the workflow starts one itself. `pr-signal` removes that label as soon as the PR is no longer green. If Jarrod adds a repo secret `AUTO_MERGE_TOKEN` (a token with the workflows permission), the workflow merges these itself and the label is never used.

Red on `main` after a merge is `prio:p0`. The dispatcher starts a builder for it first.

## A red `loosen` the owner approved

A PR that replaces check lines under the 2026-10-25 rule in [`../DECISIONS.md`](../DECISIONS.md) keeps `loosen` red, and so does a change in `scripts/size-prove.mjs` that edits a check line. Such a PR merges only when every line `loosen` reported is named for the PR's exact head: by Jarrod's `Owner answer` comment, or by a reviewer and Fable together ([Two OKs instead of his yes](#two-oks-instead-of-his-yes)). In his answer, each proof file gets one marker on a line of its own:

```
<!-- owner-replaced: {"head":"<head SHA>","file":"scripts/table-menu-prove.mjs","lines":["<old line>"]} -->
```

Each old line is copied exactly from the `loosen` job log, everything after `removed or edited check line: `. A line reported twice is named twice. The marker needs no label. It counts only in a comment that starts `Owner answer (Desk page`, from a trusted account, and only the newest such comment with an `owner-replaced` marker is read. Posting the comment re-checks the PR.

The workflow reads the red `loosen` job's own log for the head. `loosen` counts as met only when all of these hold:

- the head has one `loosen` run, and it completed as a failure;
- the base's copy of `loosen-prove` failed by itself, so the PR's own copy never ran;
- every reason it gave is `removed or edited check line` in a proof file. A lower check count, a new `.skip`, an added `process.exit(0)` or a deleted proof still refuses;
- the log holds one run line and one summary, so a second report can't hide the real one;
- the PR changes no file under `.github/`, old paths of renamed files included. A `pull_request` run uses the PR's own `ci.yml`, which could print a fake report into that log;
- the markers cover every reported line in its own file. On the two-OK route, the reviewer's markers cover every line and Fable's cover every line.

So a PR that replaces check lines and also registers a proof in `ci.yml` has to be split. Land the `ci.yml` change in its own PR first. In the same PR, no marker counts, even with `owner-merge`, and only Jarrod can merge it on GitHub.

It lifts nothing else. The review, `checks`, the head pin and the governance rule still apply, so on this route a change to `scripts/size-prove.mjs` also needs `owner-merge`. With a green `loosen`, it can take the [direct merge](#direct-merge-by-claude) instead. Any push makes the marker stale, because it names one head.

### Two OKs instead of his yes

Jarrod's 2026-12-27 card answer ([`../DECISIONS.md`](../DECISIONS.md)): a replaced check line no longer needs his own yes. Two OKs stand in for it. That holds for a line an approved design made obsolete, and for a test fix that replaces a line with an equal or stricter one. Both are for the PR's exact head, and both name every line `loosen` reported, in the marker shape above.

1. **The reviewer's.** The reviewer runs on a model other than the builder's. For each replaced line it plants a fault that the old line caught, and sees the new line fail too. It does that for every case the old line covered: each size, seat and state. Its review lists the faults and pastes the output. Only when every new line is at least as strict does its clean review carry the markers, one per proof file, each on a line of its own above the footer:

   ```
   <!-- review-replaced: {"head":"<head SHA>","file":"scripts/table-menu-prove.mjs","lines":["<old line>"]} -->
   ```

2. **Fable's.** A Claude Fable 5.2 check in a chat of its own, never the builder's or the reviewer's chat, reads the old/new table, the diff and the reviewer's tests. If it agrees, it posts one comment after that review. Its first line is exactly `Fable decision (replaced test lines): yes`. Below that it says why in a line or two, and carries one marker per proof file, each on a line of its own:

   ```
   <!-- fable-replaced: {"head":"<head SHA>","file":"scripts/table-menu-prove.mjs","lines":["<old line>"]} -->
   ```

   When Fable does not agree, its first line is `Fable decision (replaced test lines): no`, with the reason and no marker. It is Fable's decision, never Jarrod's. It never goes in an `Owner answer` comment and never uses an `owner-` marker or label.

What stays blocked:

- **A weaker line.** A new line that misses any fault the old one caught, in any case, gets no marker: a wider tolerance, a dropped size, a looser condition, a shorter list.
- **A doubt.** When the reviewer or Fable is unsure, there is no marker. A no stands: nobody asks again about the same lines to get a different answer. The builder keeps the old line and adds the new check beside it, or asks Jarrod with a `Question:`.
- **Anything but a replaced line.** A removed check, a lower check count, a new `.skip`, a deleted proof and a PR that changes `.github/` refuse exactly as above. Nobody asked Jarrod about those.

Who may post: the reviewer's record and Fable's come from two separate chats, and neither chat is the PR's builder. Only the reviewer writes `review-replaced`, and only that Fable check writes the `Fable decision` comment. A builder writes neither. The workflow reads them only from a trusted account, as it does his answer. It counts the reviewer's markers only in the newest review, which must be clean at the head with a footer that names two different models. It reads only the newest `Fable decision` comment, counts it only when its first line is the exact yes, and only when that comment is later than the review. A marker quoted inside a code fence never counts, in either comment. So a new review, even a clean one, needs a new Fable decision. Posting Fable's comment re-checks the PR.
