# Checking the running release, and going back to an earlier one: design

Issue #39. Size: small. The deploy script, one command, one rehearsal and a README section.

## Intent

Be able to say which release runs in production and show that it is the approved one, and be able to
put the one before it back. Before this, the server ran whatever `latest` was, took `compose.yaml`
from whatever `main` had by then, kept no record of either and deleted the images it replaced. The
only way back was to build a revert, which gives other images than the ones that ran.

## Goals

- A deploy puts exactly one commit on the server: its images and its `compose.yaml`.
- The server records each release that started, with the images' digests.
- Going back uses the same images as before, through the same script as a deploy.
- A read-only command compares the server with the build records and the approved configuration.
- Going back is rehearsed away from production, again whenever the deploy files change.

## Non-goals

- No automatic rollback: a person decides.
- Migrations are not undone.
- The command doesn't record the approval. The report is kept privately, outside the repository.
- No change to what the containers may do or to the settings of the live site.

## Approaches

**Pinning a release**

- **A (picked): pull the images by commit and give them the name `latest` on the server.**
  `compose.yaml` stays as it is, so a `docker compose up -d` by hand stays on the same release.
- **B: put the commit in `compose.yaml` through a setting.** Rejected: the script would have to edit
  `deploy/.env`, which holds the secrets, or every command by hand would need the setting.
- **C: keep the earlier images on the server.** Rejected: about 1 GB for each release on a small
  shared server. The registry already keeps them.

**Going back to the same images**

- **A (picked): build and push each commit once.** The commit then names one set of images. New base
  images without another change need an empty commit.
- **B: pull by the digests in `releases.log`.** Rejected: with two builds of one commit, the commit no
  longer says which one to go back to, and the older one has no tag in the registry.

**Checking the server**

- **A (picked): a script on the server prints facts, and the comparison runs on the reviewer's
  computer.** The script is short enough to read, and the comparison has unit tests.
- **B: compare inside the API container, like `db:access`.** Rejected: the container can't see
  Docker, and an image shouldn't vouch for itself.
- **C: check from a workflow.** Rejected: its log is public and would describe the server.

## Design

- **`deploy/update-server.sh`:** takes `RELEASE`, a full commit on `main`. It pulls the three images
  first, so a missing one changes nothing, then puts the clone at that commit, starts it, and adds a
  line to `deploy/releases.log`. A lock on the server keeps two of them from running at once, because
  cancelling a run on GitHub doesn't stop what it started there.
- **`deploy/is-released.sh`:** whether the registry has a commit's three images, so the workflow
  builds a commit only once.
- **`.github/workflows/deploy.yml`:** passes the merged commit. **Run workflow** has a release field:
  filled in, nothing is built and that release is deployed.
- **`deploy/release-snapshot.sh`:** prints the containers, image digests, networks, users, limits and
  migration result. Environment variables are printed by name. For the values it prints Docker's hash
  of the settings, for the running containers and for `compose.yaml` with `.env` now.
- **`backend/scripts/release-check.ts`:** the approved configuration and the comparison, without I/O.
- **`backend/scripts/release-verify.ts`** (`npm run release:verify`): gets the snapshot over SSH, reads
  the build records, asks the site's health check, and saves the report.
- **`deploy/rollback-drill.sh`** and **`.github/workflows/rollback-drill.yml`:** the rehearsal.

## Limits

- "Approved" is what is merged to `main`. The command can't tell who agreed to it.
- The build records come from the registry. Someone who can write there can replace an image and its
  record, but `releases.log` and earlier reports would still have the old digests.
- The rehearsal uses published releases on a database without real data. It shows that the earlier
  release starts and signs in on the newer tables, not that every screen works.

## Tests

- Unit: each kind of difference is found, and nothing else. The approved components agree with
  `compose.yaml`, so a change to one without the other fails.
- The rehearsal, on pull requests that change `deploy/`. It includes a second deploy while one runs, a
  container left by hand, and a migration that fails.
