# Planting faults

`scripts/plant-faults.mjs` answers one question: if someone broke this line, would any test notice? Run it by hand, for example after a big change to a file, or when a bug got past the tests. CI never runs it.

It works on copies of the checkout, so your files are only read. In a copy it puts one small fault into the file you name, runs the proofs, and puts the line back. A fault that every proof passes with is a **survivor**.

```
node scripts/plant-faults.mjs server/host.mjs --count 300 --seed 3115 --lanes 14 --out /tmp/faults.json
```

| Option | What it does |
|---|---|
| `--count`, `--seed` | How many faults to try, and which. The same file, count and seed always pick the same faults. |
| `--proofs` | The proofs to run, as globs with commas between. The default is every `server/*prove.mjs`, more than `npm test` runs. |
| `--lanes` | Faults tried side by side. The proofs mostly wait, so 3 lanes a core works. If proofs fail without a fault, use fewer. |
| `--only` | Just these faults, by the id in the report (`line:column:kind`). Use it to check a new proof against its fault. |
| `--skip` | Proofs to leave out. |
| `--list` | Print the picked faults and stop. |

## The faults

| Kind | Example |
|---|---|
| `skip-exit` | `if (full) return refuse();` no longer returns |
| `skip-step` | one call or assignment is left out |
| `only-left`, `only-right` | `a && b` becomes `a`, or `b` |
| `boundary` | `<` becomes `<=` |
| `equality`, `drop-not`, `swap-choice`, `flip` | a yes becomes a no |
| `off-by-one` | `5` becomes `6` |

## What it takes care of

- A fault counts as noticed only when one proof fails with it, passes without it, and fails with it again. So a proof that fails at random, or because the machine is busy, does not hide a gap.
- Some proofs run real turn clocks and fail on a busy machine. If the script names one, leave it out with `--skip`, then run the survivors against it alone: `--only <ids> --proofs server/game-night-prove.mjs --lanes 2`.
- First it runs every proof without a fault. One that fails then can show nothing, so the script stops and names it.
- In that first run it also marks which statements each proof reaches. A proof that never runs the changed statement is left out for that fault. A proof that reads the file as text is always run.

## Reading the survivors

Most survivors are harmless: a log line, a limit moved by one, a guard behind another guard. For each one ask what a player would see. If the answer is "nothing", leave it. If the answer is a wrong game, a lost save, someone else's goods or a stopped host, write a check, then prove it with `--only <id> --proofs server/<your>-prove.mjs`: the fault must now be caught.

This repo is public. If a survivor shows how to cheat or take a seat, don't describe it in an issue or PR. Tell Jarrod's project in private, and write only "covered" once its check has merged.
