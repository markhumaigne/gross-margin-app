# Sales Bank Rate Deduction Calculator

A local Angular + NestJS application that reads **one Sales Report**, calculates product bank charges, subsidies and gross margins, and exports a formatted four-sheet workbook. Each product with a configured bank-payment match appears once in Item Bank Deductions. The main worksheet has exactly 21 columns, beginning with Product ID. Bank-rate configuration stays in local JSON and the current browser session. User accounts, price books and the activity log are stored in a PostgreSQL database (Supabase) through Prisma; Sales Reports and calculation results are never stored (see **What is saved**).

## Database setup

The API needs a PostgreSQL database. These steps use a Supabase project; the app only uses its two Postgres connection strings (the Supabase project URL, publishable/secret API keys and JWKS are not used, and the secret key should not be kept in `.env`).

1. Copy `backend/.env.example` to `backend/.env` (it is git-ignored; never commit it).
2. In the Supabase dashboard open **Connect → ORMs → Prisma** and fill in:

   | Variable       | Value                                                                                      |
   | -------------- | ------------------------------------------------------------------------------------------ |
   | `DATABASE_URL` | Transaction pooler (port 6543). Used by the running API and `db:setup`, with the API's own role: see **Database roles**. |
   | `DIRECT_URL`   | Session pooler or direct connection (port 5432). Used by the Prisma CLI and the demo seed. |
   | `AUTH_SECRET`  | Your own random secret of at least 32 characters, used to sign sign-in tokens.             |

   If queries through port 6543 fail with prepared-statement errors, add `?pgbouncer=true` to `DATABASE_URL` (or use the 5432 session pooler instead).

3. Install, create the tables and create the first Admin:

   ```powershell
   npm install
   npm run db:deploy -w backend
   ```

   Now give the API's role its password and put it in `DATABASE_URL` (**Database roles**, below). Then:

   ```powershell
   npm run db:setup -w backend -- --username <username> --name "<full name>"
   ```

   `db:deploy` applies the migrations in `backend/prisma/migrations`: they create the tables (`users`, `price_books`, `price_book_entries`, `activity_log`, `activity_log_settings`), their unique indexes, and turn on row level security on each table so Supabase's public data API cannot read them. The migration `20261126130000_drop_products` removes the former product catalog table (`products`) if it is still there. The migration `20261201000000_activity_log` adds the append-only activity log (see **Activity log**). The migration `20261204000000_price_book_lock` adds `locked_at` and `locked_by` to `price_books` (see **Locking a price book**). The migration `20261207000000_price_book_archive` adds `archived_at` and `archived_by`, and makes price book names unique only among books that aren't archived (see **Archiving and deleting a price book**). The app reaches the tables only through the NestJS API.

   `db:setup` creates one account, an active Admin for the person you name, and nothing else: no demo accounts and no price books.

   - **The password.** Setup asks for it twice and doesn't show what you type. It needs at least 8 characters and can't be one of the demo passwords. Or press Enter at the first question to have a 20-character password generated. Setup shows that one once, after the account is created, so keep it in a password manager straight away.
   - **In a script,** pipe the password in with `--password-stdin`: setup reads the first line of standard input.
   - **Nothing in the output.** Setup never takes a password as an argument, which would stay in the shell history. It never writes a password or its hash to its output, except a generated password, which it shows only on a terminal: it refuses to generate one when its output goes to a file or a log. The **Activity log** shows the new account as created by `(setup)`.
   - **Once only.** If the database already has any account, setup changes nothing (no account, permission, price book or log entry). It says how many accounts it found, and how many have demo usernames. To add more Admins later, use **User accounts**.

   Then sign in and set up the other accounts (see **Accounts and access**). For development with sample data, run `npm run db:seed:demo -w backend` on an empty database instead (see **Demo accounts for development and tests**).

### Database roles

The API and the migrations sign in as different roles, so the API can only do what its queries need:

| Role                                                 | Used by                                | Access                                                                       |
| ---------------------------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------- |
| `gross_margin_api`                                   | The API and `db:setup` (`DATABASE_URL`) | Only what is listed in `backend/src/database/access-model.ts`                |
| `postgres`                                           | Migrations (`DIRECT_URL`)              | Owns the tables                                                              |
| `anon`, `authenticated`, `service_role`, `authenticator` | Supabase's Data API, which the app doesn't use | None                                                              |

For example, the API can't delete accounts, change activity log entries or the retention setting, alter tables, or read the migration history. Every table keeps row level security on, with a policy for `gross_margin_api` only.

**Give the API its login, once per database.** The migration `20261222000000_api_role` creates the role without a password, so nothing changes until you do this:

1. Make a password with letters and digits only, for example with `openssl rand -hex 24`.
2. Open `psql` as the migrations' role. On the server, in `deploy/`:

   ```bash
   set -a; . ./.env; set +a
   docker run --rm -it -e DIRECT_URL postgres:17-alpine sh -c 'psql "$DIRECT_URL"'
   ```

3. In `psql`, type the password at the prompt, then allow the role to sign in:

   ```text
   \password gross_margin_api
   ALTER ROLE gross_margin_api LOGIN;
   ```

   Don't write the password in an `ALTER ROLE` statement or in the SQL Editor: it can end up in the database's log. `\password` sends only a hash.

4. In `DATABASE_URL`, replace the user `postgres.<project-ref>` with `gross_margin_api.<project-ref>` and use the new password. Leave `DIRECT_URL` as it is.
5. Restart the API (`docker compose up -d` in `deploy/`), sign in to the site and run the check below.

To go back, restore the old `DATABASE_URL` and restart the API.

**Check the access.** Run this after each change to the database's roles or tables, and for every review:

```powershell
npm run db:access -w backend
# On the server, in deploy/: docker compose exec api node dist/backend/src/access-check.js
```

It compares the grants, table ownership, row level security, policies and sign-ins with the access model. It reads only the database's catalogs, in a read-only transaction. The exit code is 0 when nothing differs.

- **Differences** need fixing, or an exception the database owner approves.
- **Platform access** is what superusers and Supabase's own service roles have. The app can't change it, so the database owner approves it as an exception.

**Record the review privately,** not in the repository or an issue: the report, the review date, the reviewer, and each approved exception with its reason, owner and next review date.

### Test database

Tests that touch the database use a separate `test` schema in the same Supabase project, never the real `public` schema. Add to `backend/.env`:

| Variable            | Value                                                                           |
| ------------------- | ------------------------------------------------------------------------------- |
| `TEST_DATABASE_URL` | `DATABASE_URL` with `schema=test` added (`?pgbouncer=true&schema=test` on 6543) |
| `TEST_DIRECT_URL`   | `DIRECT_URL` with `schema=test` added (`?schema=test` on 5432)                  |

`npm run test:db -w backend` and `npm run test:e2e` create and migrate that schema with `db:test:prepare`, then reset and seed it before running. Both refuse to run when the URLs are missing, differ in schema, equal the real URLs or use the `public` schema. Do not run them at the same time. They empty the tables with `TEST_DIRECT_URL` and run the API with `TEST_DATABASE_URL`, so with the API's role in it they also check that the role has the access it needs. Roles belong to the whole project: preparing the test schema creates `gross_margin_api` if it isn't there yet, without a login.

### Changing the database later

Edit `backend/prisma/schema.prisma`, then generate the SQL for a new migration folder and review it before applying:

```powershell
cd backend
npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script
```

Save the output as `backend/prisma/migrations/<timestamp>_<name>/migration.sql` and run `npm run db:deploy -w backend`. Prisma may propose dropping the hand-written parts of the first migration (the row level security statements and extra indexes); keep them.

Safety steps for every change:

- Every new table's migration must `ENABLE ROW LEVEL SECURITY` (Supabase exposes the `public` schema through its Data API), grant `gross_margin_api` what the API needs and add its policy. List the same access in `backend/src/database/access-model.ts`; `npm test` fails when the two, or the API's queries, disagree.
- Apply and test a new migration on the test schema first (`npm run test:db -w backend` runs `db:test:prepare`) before `npm run db:deploy -w backend` on the real database.
- When generating SQL with `prisma migrate diff`, delete any `DROP INDEX` lines Prisma proposes for the four hand-written indexes (`users_username_lower_key`, `users_one_accounting_head_key`, `price_books_name_lower_key`, `price_book_entries_book_product_key`) and for the CHECK constraints, and any `DROP TRIGGER` or `DROP FUNCTION` lines for the activity log's `activity_log_guard`.
- Never edit a migration that has already been applied; add a new one.

## Install and run

Use Node.js 24.15+ (or 22.22.3+ on 22, or 26+) and npm. After the database setup above, from this repository:

```powershell
npm install
npm start
```

Open **http://127.0.0.1:4200** and sign in with the Admin you created with `db:setup` (or a demo account on a development database). The API runs at **http://127.0.0.1:3000**. Stop with Ctrl+C. The API refuses to start unless `DATABASE_URL` is set and `AUTH_SECRET` has at least 32 characters.

To run separately:

```powershell
# Terminal 1
npm run start -w backend

# Terminal 2
npm run start -w frontend
```

Restart the backend after changing backend code or JSON defaults. If an old session is running, stop it with Ctrl+C before starting again; do not start a second instance on the same ports. Reload the browser and upload the Sales Report again after updating.

```powershell
npm run build
```

Build output: backend/dist and frontend/dist/browser. Run a compiled API with npm run start:prod -w backend. A separately hosted frontend must forward /api to the local API; npm start handles this automatically for development.

The API listens on 127.0.0.1 only. Set `HOST` (for example `HOST=0.0.0.0`) to listen on other addresses; the Docker image does this.

## Deploying with Docker

`deploy/compose.yaml` runs the app on a server where Traefik already serves other sites (such as n8n) over HTTPS. It builds three containers from the root `Dockerfile`:

| Container | What it does                                                                                                                  |
| --------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `migrate` | Applies new migrations (`prisma migrate deploy`) and exits. It runs before every start of the API.                            |
| `api`     | The API on port 3000. Only `web` can reach it.                                                                                |
| `web`     | nginx with the Angular build. It forwards `/api` to the API and is the only container on Traefik's network.                   |

The data stays in Supabase. The server keeps only the containers' logs (see **Logs**).

On the server (Docker with Compose v2):

1. Point the domain's DNS A record at the server. Traefik needs this to get the HTTPS certificate.
2. Clone the repository and create the settings file:

   ```bash
   git clone https://github.com/markhumaigne/gross-margin-app.git
   cd gross-margin-app/deploy
   cp .env.example .env
   chmod 600 .env
   ```

   Fill in `.env`: the domain, the network, entrypoint and certificate resolver of the Traefik already on the server (`.env.example` shows how to find them), the Supabase pooler connection strings and a new `AUTH_SECRET`. Put each value in single quotes, so that a `$` in a password is kept.

3. Build and start:

   ```bash
   docker compose up -d --build
   docker compose ps
   ```

   `migrate` should show `Exited (0)` and `api` `healthy`. Then `https://<domain>/api/health` returns `{"status":"ok"}`.

4. On a new database, give the API's role its password (**Database roles**). `migrate` has just created the role.

5. Create the first Admin, once, when the database has no accounts yet:

   ```bash
   docker compose exec api node dist/backend/src/setup.js --username <username> --name "<full name>"
   ```

   This is `db:setup` (see **Database setup**) inside the API container: type the password twice, or press Enter to have one generated and shown once. Running it again changes nothing. If the database already has accounts, for example the demo accounts, see **Demo accounts in an existing installation**.

After that, each merge to `main` updates the server by itself once **Automatic deploys** (below) is set up. To update by hand, run `git pull` and `docker compose up -d --build` in `deploy/`. Images built on the server have no build record, so **Checking the running release** reports them. To read the API's log, run `docker compose logs -f api`.

- **One API only.** Export signatures use a key held in the API's memory, so after a restart or an update people must calculate again before downloading. Sign-in pauses are kept there too, and a restart clears them.
- **HTTPS and security headers.** Plain HTTP only redirects to HTTPS. nginx (`deploy/nginx.conf`) adds the same security headers to every response (see **Checking the public edge**).
- **Sign-in limits.** nginx in `web` limits sign-in requests per visitor address, on top of the API's pause per username (see **Sign-in limits**). It takes the visitor's address from the `X-Forwarded-For` that Traefik sets, so its access log shows real visitors too. Traefik itself is not changed.
- **Request size limits.** nginx (`deploy/nginx.conf`) allows each kind of request a little more than the API does (see **Request size limits** under **Limits and data handling**), so the API is the one that refuses, with a message saying what to do. Anything larger nginx refuses itself with a general JSON message. When you change a limit in `backend/src/requests/request-limits.ts`, change the matching `client_max_body_size` too.
- **Memory.** The API may use at most `API_MEMORY_LIMIT` (default 768 MB), so a large report can't take memory from other services on the server. The API processes one workbook at a time within a budget it takes from that limit, and refuses a workbook that doesn't fit with a message saying how to split it (see **Workbook memory** under **Limits and data handling**). Measured peaks while calculating and exporting: about 620 MB for a 22,000-row Sales Report and about 900 MB for 31,000 rows. So with the default, reports up to about 22,000 rows work, and with 1 GB (`1g`) up to about 31,000. Raise the limit only if the server has that much memory free beside everything else it runs.
- **Building takes memory.** `docker compose up --build` installs the dependencies and builds Angular on the server. Automatic deploys build on GitHub instead. To update by hand on a small server shared with other services, check `free -h` first, or build on another machine and copy the images over:

  ```bash
  # on the other machine, in deploy/ with a filled-in .env
  docker compose build
  docker save $(docker compose config --images) | gzip > gross-margin-app.tar.gz
  # on the server, after copying the file
  gunzip -c gross-margin-app.tar.gz | docker load
  docker compose up -d
  ```

- **No demo accounts.** The server never adds demo accounts: Compose only applies migrations, and `db:setup` creates a single Admin. Never run `db:seed:demo` against a database a public site uses: the demo passwords are published in this README. If that database had them before, see **Demo accounts in an existing installation**.

### Automatic deploys

`.github/workflows/deploy.yml` (**Test and deploy** in the repository's Actions tab):

- **On every pull request:** it runs `npm test`, opens the production build at the sign-in page in Chrome (`npm run test:build`), and builds the three images, to check they still build. Nothing is deployed.
- **On every merge to `main`:** it does the same, then pushes the images to GitHub's container registry (`ghcr.io/markhumaigne/gross-margin-app-migrate`, `-api`, `-web`). Then it signs in to the server over SSH, through Google's Identity-Aware Proxy (IAP), and runs `deploy/update-server.sh` there:
  1. pull the three images of the merged commit
  2. put the clone at the same commit, so `compose.yaml` belongs to those images
  3. `docker compose up -d`, which runs `migrate` first, then waits for a healthy `api` before starting `web`
  4. add the commit and the images' digests to `deploy/releases.log` on the server
  5. remove this app's old images from the server; the registry keeps every release

If the tests, the sign-in page or a build fail, the server isn't touched. If `migrate` fails or the API doesn't become healthy, the run fails and shows why. Merges deploy one at a time, in order.

Every deploy restarts the API. The site is unavailable for up to a minute, and anyone in the middle of a calculation has to calculate again before downloading. Merge when nobody is working on a report. New migrations run against the live database as soon as the pull request is merged.

**Set up once:**

1. **Make a key just for deploys**, on your own computer:

   ```bash
   ssh-keygen -t ed25519 -N "" -C "gross-margin-app deploy" -f gross-margin-deploy
   ```

   Add the contents of `gross-margin-deploy.pub` as a new line in `~/.ssh/authorized_keys` of the server account that runs the app. That account must be able to run `docker` without `sudo` (be in the `docker` group) and `git pull` in the clone.

2. **Let GitHub's deploys through IAP.** The server's SSH port is closed to the internet, so the deploy signs in to Google Cloud as a service account that can only open a tunnel to this VM. No Google key is stored: Google checks that the request comes from this repository's `main` and its `production` environment. Someone who manages the Google Cloud project runs this once, in [Cloud Shell](https://shell.cloud.google.com):

   ```bash
   PROJECT=<project ID>
   ZONE=<the VM's zone>
   VM=<the VM's name>
   REPO_ID=<the repository's number: gh api repos/markhumaigne/gross-margin-app --jq .id>
   ACCOUNT="github-deploy@$PROJECT.iam.gserviceaccount.com"

   gcloud config set project "$PROJECT"
   gcloud services enable iap.googleapis.com iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com

   gcloud iam service-accounts create github-deploy --display-name="GitHub deploys"
   gcloud iam workload-identity-pools create github --location=global --display-name="GitHub Actions"
   gcloud iam workload-identity-pools providers create-oidc gross-margin-app \
     --location=global --workload-identity-pool=github \
     --issuer-uri="https://token.actions.githubusercontent.com" \
     --attribute-mapping="google.subject=assertion.sub,attribute.repository_id=assertion.repository_id" \
     --attribute-condition="assertion.repository_id == '$REPO_ID' && assertion.ref == 'refs/heads/main' && assertion.environment == 'production'"

   # This repository's deploys may act as the service account, which may look up this VM.
   POOL=$(gcloud iam workload-identity-pools describe github --location=global --format="value(name)")
   gcloud iam service-accounts add-iam-policy-binding "$ACCOUNT" --role=roles/iam.workloadIdentityUser \
     --member="principalSet://iam.googleapis.com/$POOL/attribute.repository_id/$REPO_ID"
   gcloud compute instances add-iam-policy-binding "$VM" --zone="$ZONE" --role=roles/compute.viewer \
     --member="serviceAccount:$ACCOUNT"

   # The two values for step 3.
   echo "DEPLOY_GCP_SERVICE_ACCOUNT: $ACCOUNT"
   echo "DEPLOY_GCP_PROVIDER: $POOL/providers/gross-margin-app"
   ```

   Then let the service account open the tunnel: Google Cloud console → Security → Identity-Aware Proxy → **SSH and TCP resources** → select the VM → **Add principal** → the service account, with the role **IAP-secured Tunnel User**. The VM's firewall must allow SSH from `35.235.240.0/20`, the addresses IAP connects from.

3. **Add the secrets** (GitHub → the repository → Settings → Environments → **production** → Add environment secret):

   | Secret                       | Value                                                                                  |
   | ---------------------------- | -------------------------------------------------------------------------------------- |
   | `DEPLOY_GCP_PROJECT`         | The Google Cloud project's ID                                                          |
   | `DEPLOY_GCP_ZONE`            | The VM's zone                                                                          |
   | `DEPLOY_GCP_INSTANCE`        | The VM's name                                                                          |
   | `DEPLOY_GCP_PROVIDER`        | From step 2, `projects/<number>/locations/global/workloadIdentityPools/...`            |
   | `DEPLOY_GCP_SERVICE_ACCOUNT` | From step 2, `github-deploy@<project ID>.iam.gserviceaccount.com`                      |
   | `DEPLOY_HOST`                | The server's name in `DEPLOY_KNOWN_HOSTS`, e.g. `203.0.113.10`. Nothing connects to it |
   | `DEPLOY_USER`                | The server account from step 1                                                         |
   | `DEPLOY_PATH`                | The clone's `deploy` folder on the server, e.g. `/home/<user>/gross-margin-app/deploy` |
   | `DEPLOY_SSH_KEY`             | The whole contents of `gross-margin-deploy` (the private key, without `.pub`)          |
   | `DEPLOY_KNOWN_HOSTS`         | The server's host keys, so GitHub can tell it's your server (below)                    |
   | `DEPLOY_PORT`                | Only if SSH doesn't use port 22                                                        |

   For `DEPLOY_KNOWN_HOSTS`, run this on the server, with the value of `DEPLOY_HOST` filled in: `ssh-keyscan localhost | sed 's/^localhost/<DEPLOY_HOST>/'`.

   With the GitHub CLI, from the folder holding the key: `gh secret set DEPLOY_SSH_KEY --env production < gross-margin-deploy`. Then delete the private key file from your computer: GitHub keeps the only copy it needs.

After the first automatic deploy, remove the images the server built before: `docker image rm gross-margin-app/migrate gross-margin-app/api gross-margin-app/web`.

**Deploy again** without a new merge: Actions → **Test and deploy** → **Run workflow** on `main`. Each commit is built once, so this deploys the same images again. For new ones with the current base images, merge an empty commit (**Security review of a release**, step 4).

### Going back to an earlier release

This puts an earlier release's own images back, with its `compose.yaml`. Nothing is built or tested again, so it is quicker than a revert and gives exactly what ran before.

**Rollback owner:** [markhumaigne](https://github.com/markhumaigne), who owns the repository and the server. The owner decides to go back, does it, and checks the result.

1. Find the release: `tail deploy/releases.log` on the server lists the releases that started, newest last. Take the one that ran before the release you are removing. The repository's **Deployments** page (production) has the older ones. Copy the full commit.
2. On GitHub: Actions → **Test and deploy** → **Run workflow** on `main`, and paste the commit in the release field. If a deploy is still running, cancel it first: they run one at a time. What it already started on the server can go on for a while, and going back waits for it, up to 10 minutes.
3. Check the site: `https://<domain>/api/health`, sign in, and one calculation. Then check out that commit and do **Checking the running release** (below). If that commit is from before `release:verify` existed, compare the digests in `releases.log` instead.
4. Revert the pull request that caused it before merging anything else: the next merge deploys the newest `main` again.

**If a migration failed**, the site is down and every release stops at `migrate`, the earlier one too, until Prisma is told that the migration was undone. Before step 2, on the server in `deploy/`:

1. Find the migration's name: `docker compose logs migrate`. Keep this output private: it has the database's address.
2. In the database, undo by hand whatever the migration already changed.
3. Clear it, then go back as above:

   ```bash
   docker compose run --rm --no-deps migrate ../node_modules/.bin/prisma migrate resolve --rolled-back <migration name>
   ```

If GitHub can't deploy, do it on the server, in `deploy/`:

```bash
git fetch
git show origin/main:deploy/update-server.sh | DEPLOY_PATH="$PWD" RELEASE=<full commit> bash -s
```

- **Migrations are not undone.** The earlier release runs on the newer tables. That works while migrations only add things. Before merging one that removes or renames something the running release uses, plan how to go back.
- **`deploy/.env` is not part of a release.** If a setting changed too, restore it by hand.
- **Don't delete the images** of releases you may go back to from the repository's Packages.

**Rehearse it** with Actions → **Rollback drill** → **Run workflow**, or `bash deploy/rollback-drill.sh` on a Linux computer with Docker. Never run it on the server. With the real update script and the released images, a new clone and a throwaway database, it deploys a release, deploys the one after it and goes back. Each time it checks the images, `compose.yaml`, the migrations, the health check and signing in. It checks too that a second deploy waits for the first, that a container left by hand doesn't matter, and that the steps for a failed migration work. It also runs on every pull request that changes `deploy/`. It uses published releases, so it can't cover a migration that isn't merged yet.

To undo the code as well, use the pull request's **Revert** button and merge the revert. That builds and deploys new images.

### Checking the running release

Do this after a change to `deploy/`, the `Dockerfile` or the server, and after going back. It compares what runs on the server with the approved release: the commit that is checked out, its images' build records in the registry, and its `compose.yaml`.

```powershell
git switch main
git pull
npm run release:verify -- <user>@<server> /home/<user>/gross-margin-app/deploy
```

This needs SSH access to the server, and Docker's command line on your computer, but not a running Docker there. With SSH only through IAP, open the tunnel first (`gcloud compute start-iap-tunnel <VM> 22 --local-host-port=localhost:2222 --zone=<zone> --project=<project ID>`), add a `Host` to `~/.ssh/config` with `HostName localhost`, `Port 2222`, the `User` and the `IdentityFile`, and give that `Host` instead of `<user>@<server>`. It runs `deploy/release-snapshot.sh` on the server, which only reads. Of settings it reads the names, not the values. It checks that:

- **the images** of `migrate`, `api` and `web` have the digests in the registry, and their build records name this commit
- **the settings** are what `compose.yaml` and `deploy/.env` say now (Docker compares a hash, so no value is shown), and each container gets only the ones it needs
- **access** is as approved in `backend/scripts/release-check.ts`: users, networks, ports, folders, memory limit and restarts, and that only its owner can read `deploy/.env`
- **the migrations** of this release are all applied, the API is healthy and the site answers over HTTPS
- **the release to go back to** is recorded, and the registry still has the same images

The exit code is 0 when nothing differs. Fix each difference, or approve it as an exception with a reason, an owner and an end date. For the database's side, also run `db:access` (**Database roles**).

**Keep the report private.** It is saved in `release-reviews/`, which is git-ignored: fill in the reviewer and the date, and store it where only the people responsible can read it. In issues and pull requests, give only the review date, the overall outcome and follow-ups that don't describe the server.

### Security review of a release

Once a month, and after a release that changes a package or a base image, compare what is deployed with current security advisories. Dependabot opens the month's update pull requests as the reminder (`.github/dependabot.yml`).

1. When the release's **Test and deploy** run has finished, check out that commit and collect its components. This needs Docker's command line, but not a running Docker:

   ```powershell
   git switch main
   git pull
   npm run release:review
   ```

   It saves a folder in `release-reviews/`, named after the date, time and commit. Running it again makes a new folder, so decisions already filled in are kept:

   | File             | What it has                                                                                             |
   | ---------------- | ------------------------------------------------------------------------------------------------------- |
   | `components.csv` | Every component: its version, runtime or build and test, the images it ships in, and where it came from |
   | `advisories.csv` | Each npm advisory, what is shipped first, with empty columns for the decision, owner and target date    |
   | `release.json`   | The date, the commit and the images' digests                                                            |
   | The rest         | The full npm report and each image's component list                                                     |

2. Run the three `docker scout cves` commands it prints, for the operating systems, Node and nginx. They need a Docker account (`docker login`). For SheetJS, which npm doesn't cover, read [its advisories](https://cdn.sheetjs.com/advisories/).
3. For each advisory, fill in an owner and a target date, or an exception with its reason and the date it ends.
4. Make the updates in a pull request: `npm audit fix`, or `overrides` in `package.json` for a package that another one holds back. Remove an override once that package has caught up. From npm 12, add `--allow-remote=root`, because SheetJS isn't in the npm registry. Run `npm test`, `npm run test:db -w backend` and `npm run test:e2e`. When no package changed, merge an empty commit to get images with the current base images: `git commit --allow-empty -m "build: current base images"` on a new branch. **Run workflow** doesn't build a commit again.

**Keep the folder private.** It is git-ignored, and this repository is public: store it where only the people responsible can read it. In issues and pull requests, give only the review date, the overall outcome and follow-ups that name no component.

### Checking the public edge

What browsers get from the site's address, after Traefik and nginx. Check it after a change to `deploy/`, `frontend/src/index.html`, `frontend/angular.json` or the server's Traefik.

**The approved policy.** The headers are the ones at the top of `deploy/nginx.conf`, on every response: pages, files, the API's answers and errors.

| What              | Policy                                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------ |
| HTTPS             | Plain HTTP only redirects to the same page. Browsers then use HTTPS by themselves for a year                             |
| Content           | Scripts only from the site itself, never inline. The page can't be shown inside another site                             |
| Referrer and type | Other sites aren't told which page a visitor came from. Browsers don't guess file types                                  |
| Caching           | API responses, downloads included, are never stored. Pages are checked again each time. Hashed files are kept for a year |
| Other origins     | None. The app and its API share one address, and the API uses no cookies, so no other site is given access               |

**Exceptions:**

| Exception                         | Why                                                                   | Owner        |
| --------------------------------- | --------------------------------------------------------------------- | ------------ |
| Inline styles are allowed         | Angular adds each component's styles to the page                      | markhumaigne |
| Fonts load from Google            | The design uses two of its fonts. Without them, system fonts are used | markhumaigne |
| HTTPS isn't forced for subdomains | The parent domain has other sites, which decide for themselves        | markhumaigne |

1. After the deploy, with the deployed commit checked out, compare the site with the policy. It only reads, and exits with 0 when nothing differs:

   ```powershell
   npm run edge:check -- https://<domain>
   ```

2. In a browser with the developer tools' Console open, sign in, check that the fonts look right, download a report made from a synthetic workbook, and sign out. The Console must not mention the Content Security Policy.
3. Fix each difference, or add it to the exceptions with a reason and an owner.

**Keep the output private.** In issues and pull requests, give only the review date, the overall outcome and follow-ups that don't describe the server.

## Use the calculator

1. Upload a Sales Report (.xlsx or .xls, up to 10 MB). If it is too large to process, the message says how to split it, for example into shorter date ranges; upload and calculate each part.
2. Select its worksheet. Inspect the first ten rows, detected headers and row count. Override column mappings or the header row when necessary.
3. Check **Cost basis** and **Explicit payment amounts apply to**. The supplied report is recognized as unit cost with invoice payment amounts repeated across products.
4. Review rates, banks, branches, aliases, patterns and non-card methods.
5. Click **Calculate Bank Rate Deductions**.
6. Review all 21 columns, search by Product ID/invoice/product, and click any column header to sort. Inspect Needs Review reasons. **Price ID** shows the POS Price ID of each sale; **Supplier Support** shows the PS price book Support for that product × quantity (Support saved in Price books is sent with Calculate, so recalculate after changing it).
7. Click **Download Calculated Excel Report**.
8. Below the results, review **05 Gross margin by product** and **06 Price book comparison** (see below).

No file to hand? Click **Download sample Sales Report by Product** on the upload card: a demo export in the POS layout (title rows, header on row 5, Price IDs, footer rows) that runs through every step.

Editing the file selection, mappings, cost basis or configuration clears the previous calculation. The download is available only after successful calculation. Financial results are snapshots: editing settings in Excel requires importing those settings and calculating again. The calculator lives at `/calculator`. Its upload, edited rates and results are kept while you visit other pages and are cleared when you sign out or refresh.

## What is saved

| Data                                                                   | Saved in the database | Notes                                                               |
| ---------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------- |
| User accounts (name, role, status, price book access, hashed password) | Yes                   | Passwords are stored as bcrypt hashes; the API never returns them.  |
| Price books and their products, prices, Support and memos              | Yes                   | Shared by everyone who uses the same database.                      |
| Activity log (who did what, when, before/after values)                 | Yes, for 60 days      | File names and totals only, never sales rows. See **Activity log**. |
| Sales Reports, calculation results, exported workbooks                 | No                    | Held in memory for the request or in the browser until you leave.   |
| ZenPOS price book files                                                | No                    | Read in the browser; only the resulting price book is saved.        |
| Bank-rate settings (rates, banks, branches, aliases)                   | No                    | Local JSON defaults plus your session edits; use Export settings.   |

Sign-in uses a token valid for 12 hours that the browser keeps in the tab's sessionStorage. Refreshing the page keeps you signed in on the same page but clears the uploaded report; signing out or closing the tab ends the session. Accounts, price books and the activity log are kept in the database. Do not use real customer or employee information in demonstration data.

### Sign-in limits

After 5 unsuccessful sign-ins for one username within 15 minutes, that username is paused for 15 minutes. The fifth unsuccessful attempt gets "Too many unsuccessful sign-ins. Try again in N minutes." (HTTP 429 with `Retry-After` in seconds), and so does every attempt during the pause, even with the right password, which is not checked then. The pause ends on its own and is not extended by more attempts; a successful sign-in clears the count. The username is matched the way sign-in matches it, ignoring capitals and surrounding spaces, and a username with no account is paused the same way, so the answer never shows whether an account exists. Other usernames are not affected, so people who share a connection still sign in. Each refused attempt is logged as a failed sign-in with the message the person saw (see **Activity log**); passwords and tokens are never logged. An attempt whose password could not be checked, because the database did not answer, does not count. A sign-in request larger than 10 KB is refused (HTTP 413) before it is read. The counts are kept in the API's memory, so restarting the API (`docker compose restart api` in the Docker deployment) clears every pause. That is the way out if someone keeps a username paused on purpose, which anyone who knows the username can do by trying it 5 times every 15 minutes.

In the Docker deployment, nginx also limits sign-in requests from one visitor address: 31 at once, then one every 2 seconds, which is enough for an office on one connection to sign in together. Past that, it answers "Too many sign-in attempts from this network. Try again in a minute." If the domain is served through another proxy, such as Cloudflare's, the address nginx sees is that proxy's.

### Accounts and access

A new installation starts with one account: the Admin that `db:setup` created. That Admin signs in and:

1. on **User accounts**, adds an account for each person. The Accounting Head and Product Head can't be created directly, so add those two people as Admin, Product Manager or Product Assistant first;
2. on **User accounts**, uses **Transfer Accounting Head** and **Transfer Product Head** to give those roles to the right people. Until then, each shows **None assigned**. An Admin can't transfer either role to their own account.

| Module                                                       | Admin | Accounting Head | Product Head | Product Manager / Assistant |
| ------------------------------------------------------------ | ----- | --------------- | ------------ | --------------------------- |
| Bank rate calculator (`/calculator`, incl. product sections) | ✓     | ✓               | –            | –                           |
| Price books (`/price-books`)                                 | all   | –               | all          | only their access           |
| Import ZenPOS price books                                    | ✓     | –               | ✓            | –                           |
| Lock and unlock price books                                  | ✓     | –               | ✓            | –                           |
| Archive, restore and delete price books                      | ✓     | –               | ✓            | –                           |
| Archive (`/archive`, archived price books)                   | ✓     | –               | ✓            | –                           |
| Accounts (`/accounts`, list and manage accounts)             | all   | –               | their team   | –                           |
| User accounts (`/users`, add accounts)                       | all   | –               | their team   | –                           |
| Activity log (`/activity`)                                   | all   | all             | own + team   | own                         |

The old `/sales-report` address forwards to the calculator. The sidebar shows only permitted modules, route guards send signed-out visitors to sign in (returning them afterwards when their role allows it) and send others to **Access denied**, and the API enforces the same permissions on every request. At most one account holds Accounting Head and at most one holds Product Head: an Admin transfers either role on **User accounts**, choosing the previous holder's new role in the same step. The last active Admin cannot be demoted or deactivated, and Admins cannot deactivate themselves. Inactive and resigned accounts cannot sign in.

**Usernames and passwords.** On **Accounts**, **Username** changes an account's username: an Admin can change any account's, their own included, and the Product Head their Product Managers' and Product Assistants'. The new username follows the rule for new accounts (3–32 letters, numbers, dots, dashes or underscores, unique ignoring capitals). Nobody is signed out: the person signs in with the new username next time, and **Activity** still shows what they did before the change. **Password** on someone else's row resets their password and signs them out everywhere. On an Admin's own row, **Password** asks for the current password, then the new one twice; the Admin stays signed in on that tab and their other sessions are signed out. A wrong current password counts as a failed sign-in for that username (see **Sign-in limits**). Only Admins change their own password; everyone else's is set by an Admin, or by the Product Head for their team. Accounts are never deleted, so their history stays: **Deactivate** stops one from signing in.

### Demo accounts for development and tests

`npm run db:seed:demo -w backend` creates these accounts, and three demo price books (PL000013, PL000030 and PL000034), on an empty development database. It does nothing if the database already has accounts, and it refuses to run with `NODE_ENV=production`. The database and browser tests load the same accounts into the test schema by themselves.

| Username         | Password             | Role              | Price book access   |
| ---------------- | -------------------- | ----------------- | ------------------- |
| admin            | Admin123!            | Admin             | All                 |
| accounting       | Accounting123!       | Accounting Head   | – (calculator only) |
| productteam      | Product123!          | Product Head      | All                 |
| productmanager   | ProductManager123!   | Product Manager   | Every PL price book |
| productassistant | ProductAssistant123! | Product Assistant | PL000013 only       |

These passwords are public (they are in this README and the source). Use them only on your own computer or a test database, never on a database that a shared or public site uses. A real installation starts with `db:setup` instead.

### Demo accounts in an existing installation

A database that was set up with the old `db:seed` command has the five demo accounts, and anyone who has read this README knows their passwords. `db:setup` won't change such a database: it reports how many accounts have demo usernames. To make the installation safe, sign in as an Admin and follow these steps in order:

1. **Review the demo accounts.** On **Accounts**, look for the usernames `admin`, `accounting`, `productteam`, `productmanager` and `productassistant`. Their names start with "Demo" unless someone changed them. Click **Activity** on each row to see when it signed in and what it changed, and check any action you can't explain.
2. **Keep an active Admin of your own.** Before you change `admin`, add an Admin account for yourself on **User accounts** with a new password, sign out, and sign in with it. The app never lets the last active Admin be deactivated or lose the role, and never lets an Admin deactivate their own account, so do this first.
3. **Transfer the head roles.** `accounting` (Accounting Head) and `productteam` (Product Head) can't be deactivated while they hold their roles. Add an account for each real person on **User accounts**, then use **Transfer Accounting Head** and **Transfer Product Head** there. Choose Product Manager or Product Assistant as the demo account's new role.
4. **Retire the demo accounts.** On **Accounts**, deactivate each demo account, `admin` last, while signed in as your own Admin. If a real person keeps using one, reset its password (**Password**) and change its name (**Name**) instead. You can't see whether a published password was ever changed, so reset it anyway. A reset signs that account out everywhere.
5. **Check the result.** **Accounts** should show at least one active Admin that belongs to a real person, both head roles held by real people, and each demo account either inactive or renamed for a real person with a reset password.

The demo seed also added three price books (PL000013, PL000030 and PL000034). If you don't use them, archive them on **Price books** and delete them on **Archive**.

### Product Head, Product Managers and Product Assistants

The **Product Head** manages the product side. They add accounts on **User accounts**, and on **Accounts** they see only their Product Managers and Product Assistants. They can:

- **add** an account (the person's name is required, and it shows everywhere the account appears: the user list, "updated by" on price books and the activity log);
- choose its **price book access**: any of the Price ID types **PS** (external promotion with supplier support), **PI** (internal promotion) and **PL** (managed price), and/or specific Price IDs such as PS000015;
- **rename** it, **reset its password** (which signs that person out everywhere), switch it between Product Manager and Product Assistant, **activate** or **deactivate** it;
- mark it **Resigned** when the person leaves. A resigned account can't sign in, loses its access and can never be reactivated (create a new account if the person comes back), but it stays listed with its name, the date and its activity.

Admins can do all of this for any account, and **Transfer Product Head** when the Product Head changes.

A Product Manager or Product Assistant sees only the price books in their access: every book of a granted type, plus each granted Price ID. Within that access they can add and remove products, change Support, activate, deactivate and duplicate. Only the Product Head and Admins archive, restore and delete price books. They can create a new price book only in a type they were granted. A book they create or duplicate is added to their access. Everything else is hidden from the list, search and direct links, and the API answers "Price book not found." for it, the same as for a Price ID that doesn't exist. Access is read again on every request, so a change applies on the person's next action. Deleting a price book removes every grant to it, so a Price ID used again later never inherits old access. These limits apply to managing price books only: the calculator still matches sales against every price book that isn't archived. A book the Product Head has locked can't be changed by anyone (see **Locking a price book**). Archived books are never shown or sent to Product Managers and Product Assistants (see **Archiving and deleting a price book**).

### Locking a price book

Once a promo has been checked, for example after a Product Manager or Product Assistant has entered its Support, the Product Head (or an Admin) clicks **Lock** on its row in **Price books** or on the price book itself. Any Price ID type can be locked: PL, PS or PI.

While a price book is locked:

- **nobody can change it**, the Product Head and Admins included: not its details or prices, not its products, not its Supplier Support. It can't be activated, deactivated, duplicated, deleted or updated by a ZenPOS import either. The screens disable those controls, and the API refuses the request with **409** "Price book PS000015 is locked by … Ask the Product Head or an Admin to unlock it first.";
- **it stays as it was**: an active promo stays active, and the calculator keeps applying its prices and Support. Locking doesn't change **Last updated**;
- the list and the price book show **Locked**, with who locked it and when.

Only the Product Head and Admins see **Unlock**. Unlocking makes the price book and its Support editable again, and it can be locked again whenever needed, for example after fixing a Support amount. Product Managers and Product Assistants can't lock or unlock, even the books in their access: the API answers **403** (`PATCH /api/price-books/:id/lock`).

### Archiving and deleting a price book

The Product Head and Admins remove a price book in two steps:

- **Archive**, on its row in **Price books**, is a soft delete. The price book stays in the database with its products, prices and Support, marked **Archived** with who archived it and when, and it is **deactivated**. After a confirmation, it leaves the list: it isn't shown under All, Active or Inactive, or in search. The activity log records the archive and, for an active book, Status going from Active to Inactive.
- **Delete**, only on the **Archive** page, removes an archived price book and its products from the database for good, after a confirmation that names the Price ID and says it can't be undone. Price books has no Delete: a book has to be archived first. The API refuses to delete a book that isn't archived with **400** "Price book PL000030 is not archived. Archive it before deleting it for good.".

While a price book is archived:

- **the calculator ignores it completely**: neither its price nor its Supplier Support applies. Archive a promo that was wrong or has ended and whose Support shouldn't be claimed. To stop a promo's price but keep its Support for past sales, deactivate it instead: an inactive PS book still earns Support;
- **it can't change**: it can't be edited, activated, deactivated, duplicated or locked until it is restored. The API answers **409** "Price book PL000030 is archived. Restore it first.";
- **its Price ID stays taken**: a new price book or a ZenPOS import with that Price ID is refused with "Price ID … is archived. Restore it, or delete it for good, before using it again.";
- **its name is free**: another price book may use it. Names stay unique, ignoring case, among the books that aren't archived.

To find an archived price book, open **Archive** in the sidebar, under Price books (`/archive`). It lists only archived books, with who archived each one and when, and search works within it. Each one has **Restore** and **Delete**, and opening one shows **Back to archive**. Restoring puts the book back with its products, prices and Support, but **inactive** ("PL000030 restored as inactive."): archiving deactivated it, so activate it to use its prices again. Like any inactive book, the calculator then ignores its prices, and an inactive PS book still earns Support. If another book took its name in the meantime, the restored book gets its Price ID added, for example `November Monitor Sale (PL000030)`, the same way a ZenPOS import handles a name that is taken.

A locked price book can't be archived or deleted until it is unlocked. Product Managers and Product Assistants see no Archive, Restore or Delete and no Archive page: opening `/archive` shows the access-denied page. The API refuses those requests from them with **403** (`PATCH /api/price-books/:id/archive` with `{ "archived": true | false }`, `DELETE /api/price-books/:id`), and never sends them archived books: to them an archived Price ID answers "Price book not found.", and a new book with that Price ID is told "Price ID … is already used.".

### Moving Product Team accounts

The migration `20261202000000_product_roles` turns the `product-team` role into `product-head`. With exactly one Product Team account (the default `productteam`), that account becomes the Product Head. With more than one, the migration stops before changing anything and names them, so an Admin can choose. In the Supabase SQL editor, keep the chosen account and turn the others into Product Managers:

```sql
ALTER TABLE users DROP CONSTRAINT users_role_check;
UPDATE users SET role = 'product-head' WHERE username = 'chosen.username';
UPDATE users SET role = 'product-manager' WHERE role = 'product-team';
```

Then mark the failed migration as rolled back and deploy again (the migration adds the role check back):

```powershell
npx prisma migrate resolve --rolled-back 20261202000000_product_roles
npm run db:deploy -w backend
```

The new Product Managers start with no price book access; the Product Head gives it on **Accounts** (**Access**).

After deploying, sign in as an Admin and, on **Accounts**, reset the Product Head's password and set its name to the person who uses it.

### Activity log

Every signed-in user has **Activity log** (`/activity`) in the sidebar. It lists log entries newest first: the date and time (stored in UTC, shown in Philippine time), who acted (username, name and role **as they were at the time**), the action, the records it affected (Price IDs, usernames or file names) and whether it succeeded or was refused. Click an entry to see its full before and after values, e.g. a Net Price going from ₱2,795.00 to ₱2,495.00 or a role going from Product Manager to Admin. **Activity** on a row of **Accounts** opens the log filtered to that account (`/activity?account=<id>`), including what it did under an earlier username; older links that name a username (`/activity?person=<username>`) still find what was done under that username. Filter by person (one entry per account, shown with its latest name and username), role, action, record (an exact Price ID, username or file name), date range and result. The role and action lists offer only what can appear in that viewer's log: the Product Head's role list has only Product Head, Product Manager and Product Assistant; the Accounting Head's action list has only sign-in, Calculator and activity log actions; and the Product Head and product staff get no Calculator actions. **Export to Excel** downloads the filtered list (and is itself logged).

Who sees what is decided by the API, not just the screen (`shared/accounts/roles.ts`): Admins see every account's entries; the Product Head sees their own, their Product Managers' and Product Assistants', and earlier Product Heads'; everyone else, the Accounting Head included, sees only their own, so accounting never sees the product side's activity.

What is logged:

| Area         | Actions                                                                                                                                                                                                                                                                              |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Sign-in      | Signed in, signed out, failed sign-in (with the username that was tried, if it could be one, and why it was refused, including while that username is paused), and requests refused for lack of permission                                                                                                |
| Accounts     | Created an account, changed a role, transferred the Accounting Head or Product Head role, activated, deactivated or resigned an account, changed a name, changed a username, reset a password or changed one's own password (never the password itself), changed price book access (with each Price ID granted or revoked as a record) |
| Calculator   | Uploaded a sales file (file name, rows), ran a calculation (file name, rows, total sales, charges, subsidies, gross margin), downloaded the Excel report, imported or exported the bank configuration                                                                                |
| Price books  | Created, edited, duplicated, imported, activated, deactivated, deleted, locked, unlocked, archived or restored a price book; added or removed products; changed prices; changed Support (one save can produce several entries, one per kind of change)                               |
| Activity log | Exported the activity log                                                                                                                                                                                                                                                            |

Refused actions (a business rule, a locked or archived price book, a stale save, no permission, a wrong password) are logged with the reason. The log keeps file names and totals, never the sales rows themselves.

Rules:

- **Append-only.** The API has no route that edits or deletes entries, and the database refuses them too: a trigger on `activity_log` rejects every `UPDATE` and `TRUNCATE`, and rejects a `DELETE` unless the entry is older than the retention setting.
- **Same transaction.** Every price book and account change writes its entries in the same database transaction; if an entry cannot be saved, neither is the change. Sign-in hands out no token, and calculator downloads send nothing, unless their entry was saved.
- **The server records the log** from the signed-in account; the browser cannot write or skip entries. The database clock sets each entry's time.
- **Kept for 60 days.** The API deletes expired entries when it starts and every six hours while it runs; nothing else deletes them. To keep a record for longer, export it to Excel before it expires. The retention is a setting in the database, not a fixed number:

  ```sql
  UPDATE activity_log_settings SET retention_days = 90 WHERE id = 1;  -- 1 to 3650 days
  ```

  To run the cleanup on a schedule even while the API is stopped, enable the `pg_cron` extension in Supabase (Database → Extensions) and schedule the same delete:

  ```sql
  SELECT cron.schedule('activity-log-cleanup', '0 3 * * *',
    $$DELETE FROM public.activity_log
      WHERE occurred_at < now() - make_interval(days => (SELECT retention_days FROM public.activity_log_settings WHERE id = 1))$$);
  ```

### Logs

Everything that keeps a record of what people do, copies included. None of it is meant to hold a password, a sign-in token or the rows of a Sales Report. File names, usernames and totals are needed in the activity log, to tie an action to a person and a file, and nowhere else.

| Log | What it keeps | Who can read or export it | How long |
| --- | --- | --- | --- |
| Activity log | See **Activity log**. Text typed as a username, at sign-in or on **Accounts**, is left out when no account could have it: it is often a password typed into the wrong field. A password that could be a username can't be told apart and is kept. At sign-in only Admins see it. | In the app, by role; everyone can export what they see, and each export is logged. In the database, the members of the Supabase project. | 60 days (a setting) |
| Exports of the activity log | The entries the person saw | Whoever has the file | Until someone deletes the file |
| Database backups | The whole database, with activity log entries that the app has deleted since | Members of the Supabase project | By plan: 7 days on Pro, 14 on Team, up to 30 on Enterprise, or as set for point-in-time recovery |
| Supabase's own logs | Connections, and failed queries without their values | Members of the Supabase project | By plan: 1 day on Free, 7 on Pro, 28 on Team, 90 on Enterprise |
| `web` container (nginx) | Each request: visitor's address, time, method, path without the query string, status, size and duration. When a request fails, nginx's error line also has the full address of the page it came from, which can hold an account's id. | Whoever can use Docker on the server | The newest 30 MB, until the container is replaced |
| `api` container | Start-up, clean-ups and unexpected errors: the kind, the codes and where in the code. Never an error's message, which can quote what was typed or uploaded. | As above | As above |
| `migrate` container | The migrations it applied and the database's address | As above | As above |
| Traefik | Not part of this app. Its access log is off unless the server's owner turned it on; it then has each request's address with the query string. | Whoever runs the server | As set there; Docker's default has no limit |
| GitHub Actions | Tests, builds and deploys. No data from the app. | Anyone: the repository is public | 90 days |

**Keeping and deleting.** An activity log entry is gone everywhere once the 60 days and the backups' days have both passed, except in exports. Delete an export when its audit is done. The containers' logs are limited by size, not by age: a deploy that changes a container deletes its log. If a log still goes back more than 60 days at a review, `docker compose up -d --force-recreate` in `deploy/` starts new ones; it also restarts the app, so choose a quiet moment.

**Checking.** `npm run logs:check` starts the app on your computer with Docker, a throwaway database and a Traefik that logs every request. It uses the app with made-up records, makes it fail in a few ways, and then looks for those records in every log. It never touches the server. Run it after a change to logging, to `deploy/`, or to what the browser puts in an address.

**Entries from before this rule.** Until the release of issue #41, the activity log kept whatever was typed as a username. Those entries can't be changed, so they stay for the 60 days, and longer in backups and exports. Once, right after that release is deployed, sign in as an Admin and open **Activity log**:

1. Set **Action** to **Failed sign-in**. Look at the entries with "—" as the role: they match no account, and show what was typed.
2. Set **Result** to **Refused**, and **Action** to **Created account**, then to **Changed username**. Those entries show the username that was typed.
3. If one shows a password, or almost one, reset that person's password. Who it was is often clear from the sign-in just after it. If they use it anywhere else, they should change it there too.
4. Delete exports that have such an entry.
5. Note the date of the deploy with the review: the table above is true for entries from then on. This part can be removed from the README once those 60 days and the backups' days have passed.

**Reviewing the live logs**, when a service is added or changed, and at least every three months:

1. Run `npm run logs:check` on the released commit.
2. On the site, try to sign in once with a made-up username and password.
3. On the server, in `deploy/`: look for both with `docker compose logs`, and see how far back each log goes with `docker compose logs --timestamps --no-log-prefix web | head -n 1` (then `api`). Check whether Traefik's access log is on (`docker inspect <traefik> --format '{{json .Config.Cmd}}'`, or its configuration file) and how long it is kept.
4. In Supabase: look for both in the Postgres logs. Note the plan, the days that logs and backups are kept, and whether every member of the project still needs access.
5. In the app, check on **Activity log** who exported it since the last review, and that finished exports are deleted.
6. Write down for each log: its owner, the date, the result, how long it is kept, and any exception with an owner and a date. Keep that and any samples out of the repository and GitHub, which are public. On the issue, post only the review date, the overall outcome and follow-ups that aren't sensitive.

### Price books

Admins, the Product Head, and Product Managers and Product Assistants within their access can search, filter, create, view, edit, duplicate (as an inactive copy) and activate/deactivate price books. Products come from a ZenPOS price book import or from **Add products**, which opens manual entry of a product's details and prices; there is no shared product catalog. Click a product row (while viewing or editing a price book) to open **Edit product** with all of its details, prices, cost, Support (PS books), effective start and end, and memo; the **Edit** button on the right does the same. Nothing is kept until **Save price book**. Saving writes to the database before showing success; a failed save is reported as an error and nothing is kept. Accounting's price comparison reads the saved books, so it reflects them the next time it loads.

Price IDs follow the ZenPOS format: a prefix followed by six digits (e.g. `PL000013`, `PS000015`, `PI000005`).

| Prefix | Meaning                                         | Support                                 |
| ------ | ----------------------------------------------- | --------------------------------------- |
| `PL`   | Managed price only                              | None                                    |
| `PS`   | External promotion (supplier support or rebate) | Entered by the product team per product |
| `PI`   | Internal promotion (no rebate)                  | None                                    |

With **Auto ID** on, choose the type (**PL**, **PS** or **PI**) and the new book gets the next free number of that type, e.g. the next `PS` number for a new supplier promotion; a Product Manager or Product Assistant can choose only the types they were given. Turn it off to type an ID that mirrors a ZenPOS price list. **Duplicate** gives the copy the next number with the same prefix (a copy of `PS000005` becomes the next free `PS` number). IDs are unique (case-insensitive) and never change. The demo books are `PL000013` Standard Retail 2026, `PL000030` November Monitor Sale and `PL000034` December Holiday Promo (inactive).

**Import ZenPOS price book** reads ZenPOS "Price Book" exports (`.xlsx`, `.xls` or `.csv`), one price book per file; several files can be chosen at once. The header block gives the Price ID, name, active flag, memo (saved as the description) and Limited Period (the validity dates; `No` means effective from the import date with no expiration). Each product row keeps its own Product ID (barcodes keep every digit and leading zeros), name, Qty, to Qty, unit, Unit Price, Discount, Disc %, Price After Discount (the net price the calculator compares) and Stnd Cost. Limited Days, Time, Regions, Branches and Price Levels are not imported; ZenPOS enforces them at the till.

- A new Price ID creates the price book. If another book already uses the name, the Price ID is appended to it.
- An existing Price ID is updated from the file: name, memo, active flag, dates, prices and cost come from ZenPOS. Support, row memo and Master List Price entered in this app are kept for products still in the file; products missing from the file are removed and new ones are added without Support. With `Limited Period: No` the book keeps its effective date and loses its expiration. Re-importing the same file changes nothing.
- Rows with a blank Product ID, an unreadable or negative price or cost, or a repeated Product ID are skipped and counted.
- Each file is saved on its own and reported on its own line (for example `PS000005 updated: 2 added, 1 removed, 5 prices changed, Support kept on 64`). A file that cannot be read or is not a price book export is listed with its reason while the other files still import.

**Download sample price book** provides a demo ZenPOS export (`PS000015` Demo Headset Promo) whose headset matches the demo sales export, so Support can be tried end to end.

**Support** (PS books only) is entered by the product team on each product, in Add products or directly in the price book table, as **₱ per unit** (pesos only). PL and PI books never store Support. Margins in price books use the ZenPOS formula so imported numbers match ZenPOS:

- Margin on cost = (net price − cost) ÷ cost × 100
- Margin after support = (net price − net cost) ÷ net cost × 100, where net cost = cost − support per unit. A net cost of zero or less shows —.

Margin is always calculated; it is no longer typed in Add products. Manual and imported rows accept Qty 0 (ZenPOS uses 0 to mean any quantity).

Each product row carries its own details: Name, Qty, to Qty, Unit, Master List Price, Unit Price, Disc %, Discount, Net Price and Cost.

- **Master List Price** — the row's own value: entered in Add products or Edit product; a ZenPOS import starts it at the Unit Price and keeps the value entered in this app on re-import.
- **Net Price** — the price the calculator compares with the sale (ZenPOS Price After Discount).
- **Disc %** and **Discount** — kept as entered or imported; they are not recalculated.

Entry status is Scheduled, Active or Expired from its effective dates (Asia/Manila calendar date), and entry dates must fall inside the price book's validity. Amounts accept `₱`, `PHP` and comma groups; more than two decimals, negative and non-numeric amounts are rejected, and Disc % must be between 0 and 100.

### Product sections on the calculator (05 and 06)

After **Calculate**, the calculator reads the same uploaded file in the browser — using the worksheet, header row, column mapping and cost basis chosen for the calculation — and adds two sections. They clear when the file, mappings or rates change.

**05 Gross margin by product** groups rows by Product ID with names from the file (no catalog needed): quantity, net sales revenue, COGS, gross profit, gross margin on sales %, Support, gross margin after support % and the Price IDs used (`Regular price` for rows without one). Figures are **before bank charges**; the 21-column table keeps the after-charges GrossMargin.

- Gross Profit = Net Sales Revenue − Cost of Goods Sold
- Gross Margin on sales % = Gross Profit ÷ Net Sales Revenue × 100 (the calculator keeps margin on sales; price books show ZenPOS margin on cost)
- Support per sales row with a `PS` Price ID = ₱ support per unit × quantity sold; rows sold at ₱0 earn none. Support counts even when the PS book has since been deactivated.
- Gross profit after support = Gross Profit + Support; Gross margin after support % = that ÷ Net Sales Revenue × 100. After-support totals cover products with known cost; the Support total covers every row.

COGS uses the report's cost (unit cost × quantity, or line total cost). A product with any row missing cost shows blank COGS, profit and margin (never a partial COGS) and is excluded from cost totals; cost is never estimated. Missing IDs, refunds/negative values, zero quantities and invalid amounts are excluded and listed under **Product rows needing review** (first 200 shown).

**06 Price book comparison** covers rows that carry a Price ID: for each Price ID and product it shows quantity, actual net sales, the POS selling price, the price-book price (promotional, else updated), expected revenue (quantity × price-book price) and Support, with status _Matched_, _Price ID not found_, _Price book inactive_ or _Product not in price book_. **Support to claim** totals the Support on every line. Rows without a Price ID sold at regular price and are not compared; entry validity dates are not checked because the POS already applied the ID. Totals cover matched lines.

The calculator's parser skips the POS export footer rows (`TOTAL:` and `… NOTHING FOLLOWS …`), so they are not counted as items or listed in Needs Review. All product and price-book figures are demonstration data.

## Workbook

The filename is Sales_Bank_Rate_Deductions_YYYYMMDD_HHMMSS.xlsx, with generation time in Asia/Manila. Its four sheets are:

1. **Item Bank Deductions** — one row per product with a matched configured payment method in Tender, in source order. Cash-only, other no-charge-only, missing-payment and wholly unmatched products are omitted from this sheet and its preview. Matched products with unresolved amounts remain visible for review. No extra subtotal rows.
2. **Gross Margin by Branch & Date** — headed **Expected Gross Margin Per Branch by Date**, with exactly six columns: Date, Branch, Total Credit Card Payments, Total Cost / COGS, Total Bank Charges / Subsidy, and Gross Margin. Fully calculated matched-payment products are grouped by calendar date and branch, sorted by date then branch, with peso amounts and grand totals.
3. **Configuration Settings** — the exact editable settings snapshot used.
4. **Needs Review** — Product ID, source row, reason, source file/sheet and original parsed values for every flagged item.

The main sheet has these exact columns:

| Column | Name                    |
| ------ | ----------------------- |
| A      | Product ID              |
| B      | Sales Date              |
| C      | Branch                  |
| D      | Invoice Number          |
| E      | Product Name            |
| F      | Price ID                |
| G      | Quantity                |
| H      | Price                   |
| I      | Cost                    |
| J      | Supplier Support        |
| K      | Discount                |
| L      | Line Total              |
| M      | Payment                 |
| N      | Applied Bank Rate 1     |
| O      | Applied Bank Rate 2     |
| P      | Applied Bank Rate 3     |
| Q      | Bank Charges / Subsidy  |
| R      | GrossMargin             |
| S      | Sales Source Row        |
| T      | Tender                  |
| U      | Calculation Explanation |

Payment copies the original Sales Report Payment cell verbatim, including line breaks. Tender is the matched configured card name; with several cards they are listed in payment order, and Applied Bank Rate 1, 2 and 3 hold each card's configured rate in that same order (a 4th card's rate appears in Calculation Explanation). Bank Charges / Subsidy is the total for all cards. Original BNPL/SNPL Tender descriptions also appear in Calculation Explanation, including when they came from separate Tender columns inside the Sales Report. Bank and Status are omitted from the main worksheet and its preview; review reasons remain in Calculation Explanation and Needs Review. There is no separate payment-report input or cross-report invoice matching.

Product IDs are literal text in Column A. Headers are bold, frozen and filtered. Currency is PHP, rates are percentages and dates display as 01 Oct 2026. Review rows are highlighted. Unresolved amounts remain blank. Item Bank Deductions uses the match already produced by the configured payment matcher, including aliases, patterns and BNPL/SNPL handling. A zero rate or subsidy still qualifies; a positive charge is not required. All source items remain in the calculation audit and processed-item count, while the Item Bank Deductions tab counts only displayed matches. Missing and unmatched payments remain accessible in Needs Review.

## Verified Sales Report structure

The supplied Sales Report.xlsx was inspected and independently checked with ExcelJS against the SheetJS parser:

- Product ID, Product Name, Date, TM-INV#, Qty, Price, Cost, Discount, Net Total, Payment and Branch are detected.
- **Net Total** is the final line amount. When both Line Total and Net Total exist, Net Total takes priority. Discounts are already included and are never subtracted again.
- **Cost is unit cost** in this reference structure: repeated SKUs retain the same cost at quantities 1, 2, 5 and 8. Gross margin uses Cost × Quantity. Sheet 1's Cost column displays that calculated total product cost, matching Sheet 2. Already extended line costs are not multiplied again. Original source costs remain in the calculation audit, Calculation Explanation and exported Cost cell notes.
- Repeated **Tender / Ref / Amount** column groups inside the Sales Report supply explicit invoice payment amounts. Repetition across product rows is checked and counted once. The Payment column remains unchanged in the output.
- Text Payment values with one method/amount per line can also provide explicit invoice payments, for example “BDO 3 MOS 20,000.00” and “Cash 10,000.00”.
- A simple fully identified Payment value without amounts applies to that product's entire net total.
- The reference contains **2,202 rows**, all dated **October 1, 2026**. All are processed; exported matched items retain their original source row numbers even when omitted rows leave gaps.
- BNPL/SNPL transactions qualify when the underlying payment method matches the settings. Cash has zero bank deductions; SBC QRPH remains explicitly excluded from bank charges. Unconfigured names such as Charge, unsupported promotions, refunds and inconsistent payment evidence remain for review.
- Financial totals and review counts must be regenerated with the current matching rules. The private reference workbook is not bundled with the repository; run the real-file test below to verify its current totals.

The real-file test independently compares every source Product ID, product, invoice, branch, payment, quantity, price, cost, discount, net total and date. It checks normalized costs, margins, aggregate fees for resolved invoice payments, all exported identifiers/amounts and the complete HTTP workflow. Private source workbooks are read in memory and are not copied into the repository.

## Calculation and review rules

- Decimal.js uses 40-digit precision and PHP amounts rounded to two decimals, ROUND_HALF_UP. JSON amounts are decimal strings.
- Rates are percentages: a configured 3.50 means 3.50%. Positive rates produce bank charges; negative rates produce subsidies. Defaults use the 49-method rate table supplied on October 20, 2026.
- Receipts whose explicit payments differ from the sum of their item net totals by no more than ₱0.01 per item row (ZenPOS rounds each item) are calculated: the centavo is absorbed for allocation only, by a cash or no-charge payment when present, otherwise by the largest payment, and bank charges use the exact payment amounts. Larger differences still go to Needs Review.
- Bank charge = eligible paid amount × configured rate. GrossMargin = net line total − total product cost − signed charge/subsidy + Supplier Support. A negative subsidy increases margin.
- Supplier Support = PS Support (₱ per unit) × quantity when the sale's Price ID is a PS price book (active or not) that lists the product; ₱0 and negative sales earn none. It is included in GrossMargin, the bank summary and the Gross Margin by Branch & Date totals, and named in the Calculation Explanation. Only bank-payment rows appear on this sheet; Support on cash and other non-card sales shows in section 05.
- Exact configured names take priority, followed by explicit aliases, then unambiguous recognized spacing or configured wildcard patterns. Recognized installment spacing includes BDO 3MOS → BDO 3 MOS.
- BDO PAY is a default alias of BDO PAY/CASA and uses its current configured rate (3.00% in the supplied defaults). Calculation fills in a missing alias when BDO PAY/CASA exists and saves the effective mapping in the report's Configuration Settings. Explicit methods, aliases, patterns and no-charge settings take priority; missing targets and ambiguous rules remain unresolved. In a BDO STRAIGHT / BDO PAY split, each portion uses its own configured rate (2.85% and 3.00% by default), while the original Payment text is preserved. Reset defaults to replace an older explicit BDO PAY → BDO STRAIGHT mapping.
- The reference's payment descriptions can have a configured method followed by cardholder/reference text. Only recognized description fields allow this prefix interpretation. Original payment text is always retained.
- When Payment identifies the configured method shown in Tender, calculate the matched method's Applied Bank Rate, Bank Charges / Subsidy, and GrossMargin using the actual eligible payment amount and known product cost. A single-method payment description applies to the net line amount. Explicit splits allocate each stated card amount; another unconfigured method no longer prevents calculation of the matched portions.
- A configured card match is required for bank calculations and gross margin. Cash and Cash Payment always have zero bank deductions, even if a name, alias or wildcard setting would otherwise assign a rate. Their rate and gross margin remain blank. SBC QRPH-only rows keep all three fields blank. These rows contribute item counts only, not bank-payment financial totals. A deliberately configured card with a 0% rate still qualifies and calculates a zero charge and a margin.
- If another payment remains unconfigured, the displayed charge covers only matched methods and GrossMargin is provisional after those calculated charges. Calculation Explanation identifies excluded portions, the row remains highlighted/in Needs Review, and its amounts are excluded from confirmed summary totals. Unknown fees are not declared to be zero. SBC QRPH is explicitly configured with no bank charge, so a reconciled BDO STRAIGHT / SBC QRPH split is fully calculated.
- **BNPL/SNPL classification labels are ignored for payment matching.** Explicit matching methods, aliases and label-specific patterns take priority; otherwise standalone BNPL/SNPL words are removed and the existing matching rules resolve the underlying method. Prices, costs, payment amounts and original text are preserved. Unmatched or ambiguous underlying methods remain flagged without an invented rate. Other promotional labels still require explicit configuration.
- CASH and CASH PAYMENT are always non-chargeable. SBC QRPH, CHARGE, GCASH, ONLINE PAYMENT and SPAYLATER are default configured no-charge methods. In a split with a matched card, these amounts still participate in the existing payment allocation and gross margin, but never receive the card's rate. Manage additional no-charge methods under Configuration settings → Banks & branches → Methods with no bank charge. Older imported configurations must include SBC QRPH in that list to use its exclusion. Other unknown methods remain unresolved.
- Explicit payment amounts default to the whole invoice. Grouping uses invoice, branch and calendar date from the Sales Report. Payment evidence must agree across those product rows and equal their net sales total. Different branches/dates are separate groups. Select line scope only when the source explicitly supplies per-product payment amounts.
- For a configured bank payment combined with explicitly identified cash, excess tender is treated as cash change only when every payment method is recognized and the cash fully covers the excess. Bank amounts and rates stay unchanged; only net cash participates in allocation. For example, PAYMAYA DEBIT ₱6,000 plus cash tender ₱3,000 against ₱8,995 net sales gives ₱5 change, ₱2,995 net cash, and a ₱173.40 bank charge at the configured 2.89% rate. Original payment text and amounts are retained, and the explanation records the change. Card-only discrepancies, insufficient cash, unknown methods and invalid source values still require review.
- For known split payments, allocate each method's amount proportionally by product net sales using largest remainders in whole centavos. Round that payment's fee first, then allocate the fee using allocated item payments. Ties follow source row order. Zero-paid items receive zero fees.
- Multiple methods are combined into **one result row per product**. The explanation describes each allocated amount and fee. Multiple configured names/rates appear together rather than inventing one blended rate. Separate charge and subsidy totals remain visible in the dashboard; Sheet 2 sums their signed net adjustment.
- Rows without any matched card or configured no-charge method remain unresolved. Missing split amounts, inconsistent payment evidence, negative sales/refunds, invalid quantities or dates still require review before monetary calculation. Known names remain in Tender. A name match never fabricates payment amounts, rates or missing product costs.
- Items with negative quantities (such as -1, -2 or -0.5) are moved from Item Bank Deductions to Needs Review in both the preview and Excel export. They contribute no sales, cost, bank charges or gross margin to Sheet 2. A negative line with a positive quantity on a receipt that also has positive lines (a deposit, pre-order or voucher paid earlier and applied on this receipt) is a deduction: it reduces what is paid today, receives no share of the payments and no bank charge, and its GrossMargin is its own Line Total minus cost; the card is charged on the amount it actually paid. A negative line on a receipt without positive lines is still a refund for review. Other negative sales amounts with nonnegative quantities still remain visible when the payment is configured. Warnings and source details are preserved, with charges and margins blank pending review. A shared invoice payment stays on hold with the affected source rows identified; independent valid payments continue to calculate.
- The unknown-method warning for `Charge` and the invoice payment discrepancy message are hidden from report explanations and Needs Review text in the preview and Excel export. Item rows, review status, original diagnostics, negative-value warnings and financial validation remain unchanged; hiding these messages does not resolve a payment or calculate a missing fee.
- A missing/invalid cost leaves gross margin blank while preserving a calculable fee. Unit Cost and Total/Line Cost headers are recognized. A generic Cost outside the verified reference structure needs a basis choice for quantities other than one.
- Missing/invalid discount, price, branch or product details are reported. A supplied final net total can still support a valid fee without assuming the missing field is zero.
- Product ID detection supports Product ID, ProductID, SKU, Item Code and Product Code, plus manual mapping. Source text and recoverable displayed numeric formatting are retained, including leading zeros. No zero-padding is invented. Missing IDs stay blank with a separate warning and do not discard valid financial values. Repeated IDs/invoices never deduplicate products.
- Text dates use MM/DD/YYYY or ISO YYYY-MM-DD. Excel serial dates respect the workbook's 1900/1904 date system. Calendar dates are not shifted by browser timezone. Source dates are separate from generation timestamps.
- Monetary inputs accept comma groups, PHP/₱ prefixes and accounting parentheses. Actual fractions of a cent require review. Only numeric Excel storage noise within PHP 0.00000001 of a cent is normalized, with a note.
- Excel formulas are never executed. Cached source values can be read with a note; missing cached results and Excel errors require review.

Sheet 2 sums the existing net Line Total, Cost, signed Bank Charges / Subsidy and GrossMargin once per eligible Sheet 1 product. Cost in both sheets is the calculated total product cost, not a unit cost. Calculation Explanation marks each matched row **Included in Sheet 2** or **Excluded from Sheet 2** so the same rows can be summed directly across both sheets. All four totals use the same products. Negative quantities, cash-only and other no-charge-only rows, unmatched payments, provisional calculations, and products missing cost, date or branch are excluded. Matched items remain on Sheet 1 except negative quantities, which appear only in Needs Review. Missing/unmatched payments and other review reasons remain in Needs Review. The original Sales Report retains all source rows. Missing-ID warnings do not exclude otherwise valid amounts. A configured bank transfer qualifies through the same payment-method matching rules; an unconfigured transfer does not. Reconciled card/cash splits retain the full product sales and cost used by the existing individual gross margin; only the configured card portion incurs a fee. Branch grouping uses the same case/spacing normalization as invoice processing. No fee, subsidy or discount is deducted again.

The dashboard retains its existing totals of known validated amounts: a fully matched fee with missing cost still contributes to dashboard charges, but that incomplete product is excluded from Sheet 2. Review counts include source items and warnings once. Existing settings assign rates by payment method and bank; the branch reference list does not define separate rate overrides.

## Manage configuration

The 49 default payment methods, nine banks and 39 branches are stored in backend/src/calculator/config/bank-rates.json and branches.json. The payment-method list matches the supplied rate table; methods omitted from that table are no longer defaults. The Angular editor supports editing names/rates, adding/removing methods, banks and branches, aliases, patterns and non-card methods. Settings are session-only unless exported and reimported. Restart the backend and use **Reset defaults** (or reload the browser) to load updated defaults; imported settings preserve their saved rates and explicit aliases.

Use **Export settings**, or edit Configuration Settings from a calculated report:

- Keep the sheet name and first-row headers.
- The sheet has exactly four columns: **A Card Name, B Rate, C Bank Reference, D Branch**.
- Card Name and Rate form a pair. Bank Reference and Branch are independent lists; their row positions never assign a bank or branch to a card.
- Cell notes preserve explicit card-bank assignments, aliases, patterns and non-card methods for a complete configuration round trip. Keep those notes when editing/copying the worksheet. Manage these additional settings in the application's configuration editor.
- Renaming an existing card or bank in the exported workbook updates its saved relationships on import. Add custom payment methods with their bank assignments in the application, then export settings.
- Previously exported ten-column configurations remain importable. A plain four-column file without notes can recover bank assignments only for exact default card names; unknown assignments produce a readable error instead of guessing from row positions.
- Enter literal percentages, such as 3.50% or -2.00% for a subsidy. Excel stores these as 0.035 and -0.02. Text percentages are also accepted.
- Banks must exist in the bank list; alias/pattern targets must exist in the card list. Duplicates and conflicting names are rejected.
- Configuration formulas are rejected. Import, review and recalculate.

## API

All routes except `GET /api/health` and `POST /api/auth/login` require a signed-in, active user (`Authorization: Bearer <token>`). The permission column shows what else is needed. Admin has every permission; Accounting Head has `calculator`; the Product Head has `price-books`, `price-book-import` and `users`; Product Managers and Product Assistants have `price-books`. Account routes are further limited to the accounts the caller manages (an account they don't manage answers 404), and price book routes to the caller's price book access (a book outside it answers 404 "Price book not found."). `POST /api/auth/login` answers 429 with `Retry-After` (seconds) while the username is paused (see **Sign-in limits**).

| Endpoint                            | Permission                    | Purpose                                                     |
| ----------------------------------- | ----------------------------- | ----------------------------------------------------------- |
| GET /api/health                     | None (public)                 | Liveness check                                              |
| POST /api/auth/login                | None (public)                 | Username and password in; token and account out             |
| POST /api/auth/logout               | Signed in                     | Acknowledges sign-out (tokens are not stored on the server) |
| GET /api/auth/me                    | Signed in                     | The current account                                         |
| GET /api/users                      | `users`                       | List the accounts the caller manages (never password data)  |
| POST /api/users                     | `users`                       | Add an account (with price book access for PM/PA)           |
| POST /api/users/accounting-head     | `users` (Admin)               | Transfer the Accounting Head role                           |
| POST /api/users/product-head        | `users` (Admin)               | Transfer the Product Head role                              |
| PATCH /api/users/:id/role           | `users`                       | Change a role                                               |
| PATCH /api/users/:id/active         | `users`                       | Activate or deactivate an account                           |
| PATCH /api/users/:id/name           | `users`                       | Change the person's name                                    |
| POST /api/users/:id/password        | `users`                       | Reset the password (ends that person's sessions)            |
| POST /api/users/:id/resign          | `users`                       | Mark a Product Manager or Product Assistant Resigned        |
| PUT /api/users/:id/access           | `users`                       | Replace a PM's or PA's price book access                    |
| GET /api/pricing                    | `price-books` or `calculator` | The price books the caller may see, and what they may do    |
| POST /api/price-books               | `price-books`                 | Create a price book                                         |
| POST /api/price-books/import        | `price-book-import`           | Save imported ZenPOS price books                            |
| PUT /api/price-books/:id            | `price-books`                 | Save changes to a price book                                |
| POST /api/price-books/:id/duplicate | `price-books`                 | Duplicate as an inactive copy                               |
| PATCH /api/price-books/:id/active   | `price-books`                 | Activate or deactivate                                      |
| DELETE /api/price-books/:id         | `price-books`                 | Delete a price book                                         |

The calculator endpoints below need the `calculator` permission:

| Endpoint                  | Request                                  | Response                                             |
| ------------------------- | ---------------------------------------- | ---------------------------------------------------- |
| GET /api/config/defaults  | None                                     | Default JSON                                         |
| POST /api/excel/preview   | Multipart file; optional headerRow query | Sheets, mappings, cost basis, counts, first ten rows |
| POST /api/excel/calculate | Multipart sales and JSON-string options  | result and exportToken                               |
| POST /api/excel/export    | Unchanged result and exportToken         | Four-sheet Excel file                                |
| POST /api/config/import   | Multipart file                           | Validated settings                                   |
| POST /api/config/export   | Configuration JSON                       | Settings workbook                                    |

Calculation options contain sales: {sheet, headerRow, mapping, costBasis, paymentScope} and configuration. Mapping keys: productId, date, branch, invoice, product, quantity, price, cost, discount, lineTotal, payment, paymentAmount. Required mappings are invoice, product, quantity and lineTotal; missing optional data stays in the output with appropriate review/warnings. Cost basis is auto/unit/line; payment scope is invoice/line.

Export is signed with a random in-memory HMAC key. Modified results or results from a previous API process must be recalculated. Calculation results and uploaded files are never written to the database.

A request body is read only after the sign-in and permission checks pass, so a request without a valid session gets 401 (or 403 without the permission) before any of its body is read. Each route reads up to its operation's limit (see **Request size limits**). Over it, the answer is 413 with a message that says what to do. Invalid JSON is 400 "The request is not valid JSON."

## Limits and data handling

Uploads and reports are never written to the database. The API keeps them in memory; nginx puts a larger one in a temporary file in its container until the request ends. The browser retains the calculator session until reload. The sign-in token is the only thing kept in browser storage: sessionStorage, until you sign out or close the tab. Only an explicit download saves a file. Responses use Cache-Control: no-store. No localStorage or cookies are used.

Limits: one file per request, 10 MB/file, 30 worksheets, 50,000 rows, 200 columns, 100 MB expanded ZIP content, 2,000 ZIP entries and 100 MB serialized result (a 17-day, 43,240-row ZenPOS export produces about 56 MB; a one-day export about 4 MB). Password-protected files are unsupported. Only genuine Excel ZIP/OLE content is accepted, and from an .xlsx only its XML parts are read, so another format renamed to .xlsx is refused. What fits also depends on the server's memory (see **Workbook memory**). Split larger reports into batches.

ExcelJS writes Product IDs and original Payment text as literal string cells (never formula objects), keeping their values exact and inert. Other source strings beginning with formula-like characters are escaped. Imported configuration formulas are rejected.

### Request size limits

Ordinary requests may be at most 100 KB. The operations below have their own limits, sized to the data they carry (`backend/src/requests/request-limits.ts`):

| Operation                         | Routes                                                                              | Limit          | Why                                                                                                                           |
| --------------------------------- | ----------------------------------------------------------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Sign in                           | `POST /api/auth/login`                                                              | 10 KB          | A username and a password, read before sign-in (see **Sign-in limits**)                                                       |
| Everything else (default)         | all other routes                                                                    | 100 KB         | The largest is a Price ID access list at its 2,000-ID cap, under 100 KB                                                       |
| Create, save or import price book | `POST /api/price-books`, `PUT /api/price-books/:id`, `POST /api/price-books/import` | 10 MB          | A price book at its 20,000-product cap is about 7 MB to save and 4 MB to import                                               |
| Export calculator settings        | `POST /api/config/export`                                                           | 1 MB           | The default settings are 3.5 KB                                                                                               |
| Download a calculated report      | `POST /api/excel/export`                                                            | 100 MB         | The browser posts the result back. Calculate refuses a result that wouldn't fit, so every result it returns can be downloaded |
| Upload a workbook                 | `POST /api/excel/preview`, `POST /api/config/import`, `POST /api/excel/calculate`   | 10 MB per file | One Sales Report or settings workbook                                                                                         |
| Calculate options                 | `POST /api/excel/calculate` (the `options` field)                                   | 8 MB           | Settings plus every Support entry of PS books that aren't archived; 100,000 entries are about 7 MB                            |

A request over its limit is refused with a message naming what was too large and what to do, for example "This report is too large to download (over 100 MB). Split the Sales Report into shorter date ranges and calculate each one."

### Workbook memory

Workbooks are small as files and large in memory, so each one is processed within a budget: the API's heap limit less 64 MB for the API itself. Node sizes its heap to the container, about 400 MB for the default `API_MEMORY_LIMIT`, which leaves a budget of about 340 MB. The same limits apply to Sales Reports and imported settings workbooks (`backend/src/workbooks/`):

| When             | What is counted                                                                                | Over the budget                                                     |
| ---------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Reading an .xlsx | What it really expands to, chunk by chunk, plus 96 bytes per XML element (a cell is about two) | Reading stops there: split the report into shorter date ranges      |
| Reading an .xls  | 36 times the size of the file                                                                  | Save it as .xlsx, which needs less memory, or split it              |
| Calculate        | 1 KB per cell of the Excel report to download, or 4 times the size of the result               | Split into the number of parts given, with about how many rows each |

The costs were measured with ZenPOS-shaped reports of 5,000 to 43,000 rows. Building the Excel report takes the most memory, so Calculate checks it: every report it returns can be downloaded. How many rows fit depends on how many match a configured card and how many need review.

Previews, calculations, report downloads, settings imports and exports, and activity log exports run one at a time. Up to 8 more wait, for at most a minute. Their files are not processed until their turn; up to 32 MB of them together is received ahead, which is how the server notices that someone in line has left. Past that the answer is 503, "The server is working on other workbooks right now. Wait a minute and try again." The place is freed when the work ends, whether it succeeded or was refused, or when the person cancels or leaves. If the database takes more than a minute to answer (5 minutes when reading the entries of an activity log export), for example because its connection dropped, the work ends with a 503, "The database did not answer in time. Wait a minute and try again.", and the next one gets the place. The activity log may then still show the entry, if the database saved it late.

## Tests

`npm test`, `npm run build` and `npm run test:build` need no database. `npm run test:db` and `npm run test:e2e` need the test schema from **Test database** above.

```powershell
npm test
npm run build

# Database tests (accounts, auth, pricing, calculator access) against the test schema
npm run test:db -w backend

# Real Sales Report: source comparisons, financial checks, export and HTTP workflow
npm run test:sample -- --sales "C:/Users/Daveee/Downloads/Sales Report.xlsx"

# Opens the production build at the sign-in page, with nginx's security headers; needs npm run build and installed Google Chrome, no database
npm run test:build

# Desktop/mobile browser tests; installed Google Chrome required
npm run test:e2e

# Include the actual Sales Report in browser upload/calculate/download tests
$env:SAMPLE_SALES="C:/Users/Daveee/Downloads/Sales Report.xlsx"
npm run test:e2e
```

Browser tests use isolated API/frontend ports 3100/4300, and a second API with small limits on 3101, and close their servers after completion. The APIs they start use `TEST_DATABASE_URL`, and the suite resets and seeds the test schema first, so the real `public` data is never touched. Each test signs in with a development account first. They exercise worksheet selection, manual mappings, all 21 columns, search/sort, editable rates, Excel configuration import/export, download and mobile layout, plus role access and guards, staying signed in after a refresh, Accounting Head and Product Head transfers, account management, the Product Head's staff accounts (access, rename, password reset, resign) and price book access limits in the screens and the API, price book create/edit/duplicate/activate, lock, archive, restore and delete, manual product entry and validation, Price IDs, ZenPOS price book import, Support entry, and the calculator product, price-book and Support sections. Real-data screenshots, traces and videos are disabled. Screenshots contain only empty or synthetic test data.

`npm test` also runs the checks in `shared/` and `frontend/src/`: money and percentage rounding, role permissions, the single Accounting Head and Product Head rules, who may manage which accounts, resigned accounts, price book access rules, price calculations and validation, price book operations, ZenPOS price book parsing and re-import merging, Support and margin-on-cost math, sales export parsing and gross margin aggregation, Price ID matching and Support in the calculator, and the demo samples.

Backend unit tests (`npm test`, no database) also cover accounts, sign-in and permissions, pricing rules, row mapping and request size limits (with small limits: both sides of each boundary, separate upload and JSON limits, and refusals before a body is read), and workbook memory (with a small budget and a mock reader: reading stops at the limit and releases the file, sizes declared in the ZIP are not trusted, jobs run in turn, cancelled and refused jobs free their place, and a small workbook then goes through the whole flow). `workbook-flow.spec.ts` runs the whole flow over HTTP for every import path (see **Release checklist**). Backend calculation tests cover BDO/BPI calculations, individual products, duplicate IDs/invoices, cash, splits, multiple banks, unknown/promotional methods, missing cost/IDs, discounts, unit/line cost, subsidies, rounding, date/source-row preservation, numeric zero masks, .xls, exact export columns, formula safety, signed download validation and skipping POS export footer rows.

### Release checklist

Excel imports and exports, from upload to download and back. Use synthetic workbooks only.

1. `npm test` passes. It also runs on every pull request, and before every deploy. With small limits (`backend/test/reduced-limits.ts`), `backend/src/workbooks/workbook-flow.spec.ts` checks:

   | Path                        | Round trip                                   | Over a limit, then a valid workbook                     | Cancelled, then a valid workbook |
   | --------------------------- | -------------------------------------------- | ------------------------------------------------------- | -------------------------------- |
   | Sales Report: preview       | .xlsx and .xls                               | File size, contents, .xls contents                      | Uploading, processing            |
   | Sales Report: calculate     | .xlsx and .xls                               | File size, contents, options, report too large to build | Uploading, processing            |
   | Settings: import            | .xlsx and .xls, and from a downloaded report | File size, contents, .xls contents                      | Uploading, processing            |
   | Settings: export            | Imported back                                | Request size                                            | Sending, processing              |
   | Calculated report: download | Settings imported back                       | Request size                                            | Sending, processing              |

2. `npm run test:e2e` passes. It needs the test database, so it doesn't run on pull requests: run it before merging a change to imports, exports or limits. `e2e/calculator/workbook-limits.spec.ts` checks the messages a person sees over a limit, that a valid workbook then works without a restart, and that a download that is cut off saves no file.
3. After the deploy, sign in to the site and take one synthetic Sales Report through preview, Calculate, download and **Import Excel**. If a limit or `API_MEMORY_LIMIT` changed, use one near the largest that should fit.

## Project layout

Each feature has a folder with the same name in every layer, and each check sits next to the code it tests. [ARCHITECTURE.md](ARCHITECTURE.md) has the rules, where new code goes and how to find the code behind a screen or an API route.

```text
                 shared/          backend/src/          frontend/src/app/features/   e2e/
Price books      price-books/     price-books/          price-books/                 price-books/
Accounts         accounts/        accounts/ + auth/     accounts/                    accounts/
Activity log     activity/        activity/             activity/                    activity/
Calculator       calculator/      calculator/           calculator/                  calculator/
```

Used by every feature:

```text
shared/common/                      Money, dates and the Result type
shared/testing/                     The test harness and the loader that finds *.spec.ts files
backend/src/auth/                   Sign-in, tokens, auth guard and permissions
backend/src/setup.ts                First-time setup: creates the first Admin (db:setup)
backend/src/access-check.ts         Compares the database's roles and grants with the access model (db:access)
backend/src/database/               Prisma client, row mappers, locks and the demo seed for development and tests
backend/src/logging/                The API's logger: unexpected errors without their messages
backend/src/requests/               Request size limits and where request bodies are read (sign-in's aside)
backend/src/workbooks/              Workbook memory budget, the .xlsx reader that keeps to it, and the queue for workbook jobs
backend/prisma/                     schema.prisma, migrations and the demo seed CLI (db:seed:demo)
backend/scripts/                    Test schema preparation, and the release checks (release:review, release:verify)
backend/test/                       Test runners and helpers, the reduced limits and the API that uses them, and the real Sales Report check (test:sample)
frontend/src/app/core/              Shell, sign-in and access-denied pages, auth, guards, API and download helpers
frontend/test/                      Test runner for the shared/ and frontend/src checks (ts-node)
e2e/                                Playwright fixtures and helpers
e2e-build/                          The check that the production build opens (test:build)
sample-data/                        Instructions; private files are not bundled
Dockerfile, deploy/                 Docker images, the Compose file and nginx settings (Deploying with Docker)
```

**Where checks go.** Put a check beside the file it tests: `price-access.spec.ts` next to `price-access.ts`. Import `test` from `shared/testing/harness`. The runners find these files on their own, so nothing needs registering:

- `npm test` runs `backend/src/**/*.spec.ts`, `shared/**/*.spec.ts` and `frontend/src/**/*.spec.ts`. Frontend checks run under ts-node, so they cover framework-free code, not Angular components.
- Checks that need the test database are named `*.db.spec.ts` and run only with `npm run test:db -w backend`.
- Browser tests go in `e2e/<feature>/`.
