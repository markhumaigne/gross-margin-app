# Security review of a release: design

Issue #38. Size: small. Package updates, one command, and two settings in the deploy workflow.

## Intent

Know what a release contains, compare exactly that with current advisories, and decide on each
update. The repository and its images are public, so which component has an open advisory stays out
of them.

## Goals

- A dated list of a release's components, with runtime packages apart from build and test tools.
- It describes the released images themselves, not a new install that may differ.
- It includes what doesn't come from the npm registry: SheetJS, Node, nginx, the operating systems.
- A table of the npm advisories with room for a decision, an owner and a date.
- The updates that are available now, tested.

## Non-goals

- No scan in the public workflow: its log and files would publish the findings.
- No automatic decisions or merges.
- No major upgrade of the build tools here. It gets its own issue.

## Approaches

- **A (picked): the build stores each image's component list with the image, and a command collects
  one release into a private folder.** The list is made from the image that is deployed and has its
  digest. Docker's build already supports it, and the server's pull doesn't change: the images
  already carry a build record in the same way.
- **B: list the components from `package-lock.json` only.** Rejected: it misses Node, nginx and the
  operating systems, and can't show what an image really holds.
- **C: a scanner in the workflow.** Rejected: the results would be public, and a new advisory could
  stop an unrelated deploy.

## Design

- **`.github/workflows/deploy.yml`:** `sbom: true` for the three images. The deployed stages
  are built without the cache, so a release has the current operating system packages.
- **`Dockerfile`:** each image installs the Debian or Alpine fixes published since its base image was
  built. The API and migration images no longer contain npm, Yarn and Corepack, which come with the
  Node image, bring packages of their own that `npm audit` doesn't see, and aren't used after the
  build.
- **`package.json` `overrides`:** newer versions of packages that another package holds back.
- **`backend/scripts/release-review.ts`** (`npm run release:review`): reads the lists of the three
  images for the checked-out commit and runs `npm audit`, then saves the folder. Its name has the
  time, and an existing folder is never written to, so a second review keeps the first's decisions.
- **`backend/scripts/release-inventory.ts`:** the inventory and the advisory table, without I/O.
  "Build and test" is what the lockfile marks as development only, or as development and otherwise
  optional (`devOptional`, such as the Prisma CLI). An advisory lists only the installed versions in
  its range. "Shipped in" comes from the images, so a build tool inside an image shows. The web app
  is compiled into a few files, so for it the list has the frontend's dependencies: the most it can
  contain.
- **`.github/dependabot.yml`:** the monthly reminder.

## Limits

- `npm audit` doesn't cover the images' operating systems, Node or nginx. The command prints the
  Docker Scout commands for the same images, which need a Docker account.
- SheetJS is installed from its own site, so its advisories are read there.

## Tests

- Unit: runtime or build and test, where each component ships and comes from, the advisory table's
  order, and CSV quoting.
- The command itself is run against images built with the component list.
