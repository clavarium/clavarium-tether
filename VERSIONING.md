# Version numbers (Clavarium projects)

A number has three digits, `MAJOR.MINOR.PATCH`, following [semver.org](https://semver.org).
Example: **0.4.1-beta.2** is the second beta of the coming 0.4.1.

## The three digits

| Digit | It goes up when... |
|---|---|
| Patch (0.4.**1**) | a small detail is fixed or added |
| Minor (0.**5**.0) | a big new feature arrives |
| Major (**1**.0.0) | something changes in an incompatible way (from 1.0 on) |

## The three stages

A version keeps its number from trial to release.

| Stage | Example | npm tag |
|---|---|---|
| Trial | 0.4.1-next.3 | `next` |
| Beta | 0.4.1-beta.2 | `beta` |
| Stable | 0.4.1 | `latest` |

The number after the dash counts the trials of each stage.
A stage that makes no sense for a project is left out (for example, no beta for a tool); the other rules stay the same.

## After a stable

When 0.4.0 becomes stable, the next work is called 0.4.1-next.1: the smallest number that is enough.
A move to the next minor (0.5.0) is decided separately.

## Rules

- A published number never changes and is never reused.
- We never go down: a fix, or a version published by mistake, takes a higher number.
- The tools shipped with Clavarium (Parley, Tether, Folio, Docket, Binder) each have their own number.
- Betas and the stable ship only stable versions of these tools.
